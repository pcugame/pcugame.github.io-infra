import { createHash, randomUUID } from 'node:crypto';
import { Readable } from 'node:stream';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { mkdtemp, readdir, rm } from 'node:fs/promises';
import { validationSession } from './helpers/game-validation-fixture.js';
import { makeZip, nativeElfFixture } from './helpers/build-zip.js';
import { createGameUploadValidationWorker } from '../modules/asset-upload/validation-worker.service.js';
import { createWebglProcessingProcessor } from '../modules/webgl/processing.js';
import { createWebglProcessingWorker } from '../modules/webgl/processing-worker.js';
import { createWebglTempDiskBudget } from '../modules/webgl/processing.composition.js';
import { createProjectPublicationPlan } from '../modules/project-publication/plan.js';
import Fastify, { type FastifyInstance } from 'fastify';
import cookie from '@fastify/cookie';
import { serializerCompiler, validatorCompiler } from '@fastify/type-provider-zod';
import { beforeAll, afterAll, describe, it, expect } from 'vitest';
import type { PrismaClient } from '../generated/prisma/client.js';
import { createIsolatedMigratedDatabase } from './helpers/isolated-migrated-database.js';
import { createBuildReviewRepository } from '../modules/build-review/repository.js';
import { createBuildReviewService } from '../modules/build-review/service.js';
import { createBuildReviewController } from '../modules/build-review/controller.js';
import { createAssetUploadController } from '../modules/asset-upload/controller.js';
import { createAssetUploadService } from '../modules/asset-upload/service.js';
import { createWebglProcessingRepository } from '../modules/asset-upload/webgl-processing-repository.js';
import { createAssetUploadRepository } from '../modules/asset-upload/repository.js';
import { createFileAccessController } from '../modules/file-access/controller.js';
import { createFileAccessRepository } from '../modules/file-access/repository.js';
import { registerRouteSchemas } from '../shared/http-route-schemas.js';
import { registerAuth } from '../plugins/auth.js';
import { AppError } from '../shared/errors.js';
import type { Env } from '../config/env.js';
import type { BuildInspection } from '../modules/build-package/types.js';

const inspection: BuildInspection = {
	version: 'build-package-v1',
	outcome: 'REVIEW',
	engines: [],
	evidence: ['ELF executable: game'],
	reasons: ['unverified-native-export'],
	entryCandidates: [],
	entryPath: null,
	files: [{ path: 'game', bytes: 100 }],
};
describe.runIf(process.env['RUN_POSTGRES_INTEGRATION'] === 'true')(
	'build review authenticated HTTP and durable state',
	() => {
		let database: Awaited<ReturnType<typeof createIsolatedMigratedDatabase>>,
			db: PrismaClient,
			app: FastifyInstance;
		let operatorId: number, userId: number, operatorSession: string, userSession: string, projectId: number;
		let repo: ReturnType<typeof createBuildReviewRepository>;
		let mismatchedKey = false, bannedIp = false;
		const origin = 'http://localhost:5173';
		const config = {
			API_PUBLIC_URL: 'http://api.test',
			PUBLIC_ASSET_ORIGIN: 'http://files.test',
			S3_PROTECTED_DOWNLOAD_SIGNING_ENDPOINT: 'http://protected.test',
			S3_BUCKET_PUBLIC: 'public',
			S3_BUCKET_PROTECTED: 'protected',
			SESSION_COOKIE_NAME: 'sid',
			SESSION_IDLE_MS: 3600000,
			FILE_GATEWAY_SECRET: 'review-test-gateway-secret-32chars',
			SESSION_TOUCH_MIN_INTERVAL_MS: 3600000,
			COOKIE_SECURE: false,
			COOKIE_SAME_SITE: 'lax',
			CORS_ALLOWED_ORIGINS: [origin],
		} as Env;
		beforeAll(async () => {
			database = await createIsolatedMigratedDatabase(process.env['DATABASE_URL']!);
			db = database.createClient();
			operatorId = (
				await db.user.create({
					data: {
						googleSub: randomUUID(),
						email: randomUUID() + '@test.invalid',
						role: 'OPERATOR',
					},
				})
			).id;
			userId = (
				await db.user.create({
					data: {
						googleSub: randomUUID(),
						email: randomUUID() + '@test.invalid',
					},
				})
			).id;
			operatorSession = (
				await db.authSession.create({
					data: {
						userId: operatorId,
						expiresAt: new Date(Date.now() + 3600000),
					},
				})
			).id;
			userSession = (
				await db.authSession.create({
					data: { userId, expiresAt: new Date(Date.now() + 3600000) },
				})
			).id;
			await db.storageBucket.createMany({
				data: [
					{ bucket: 'public', visibility: 'PUBLIC' },
					{ bucket: 'protected', visibility: 'PROTECTED' },
				],
			});
			const exhibition = await db.exhibition.create({
				data: { year: 2099, title: randomUUID(), visibility: 'PUBLIC' },
			});
			projectId = (
				await db.project.create({
					data: {
						exhibitionId: exhibition.id,
						creatorId: userId,
						slug: randomUUID(),
						title: 'Review fixture',
						status: 'PUBLISHED',
					},
				})
			).id;
			repo = createBuildReviewRepository(db);
			app = Fastify();
			app.setValidatorCompiler(validatorCompiler);
			app.setSerializerCompiler(serializerCompiler);
			await app.register(cookie);
			await registerAuth(app, {
				config,
				clock: { now: () => new Date() },
				logger: app.log,
				sessions: {
					find: (id) =>
						db.authSession.findUnique({
							where: { id },
							include: { user: true },
						}),
					touch: async () => {},
					delete: async (id) => {
						await db.authSession.delete({ where: { id } });
					},
				},
			});
			app.setErrorHandler((error, _request, reply) =>
				reply.status(error instanceof AppError ? error.statusCode : 500).send({
					ok: false,
					error: {
						code: error instanceof AppError ? error.code : 'INTERNAL_ERROR',
						message: error instanceof Error ? error.message : 'unknown',
					},
				}),
			);
			registerRouteSchemas(app);
			await app.register(
				createAssetUploadController({
					service: createAssetUploadService({
						repository: createAssetUploadRepository(db),
						storage: {
							createMultipart: async () => '',
							listParts: async () => [],
							completeMultipart: async () => {},
							head: async () => null,
							abortMultipart: async () => {},
						},
						partSigner: { presignUploadPart: async () => '' },
						clock: { now: () => new Date() },
						ids: { next: randomUUID },
						config: {
							bucket: 'protected',
							sessionTtlMs: 60000,
							partSizeBytes: 1048576,
							partUrlTtlSeconds: 60,
							partUrlRefreshMax: 20,
							maxBytesFor: async () => 1048576,
						},
						authorizeProjectWrite: async (actor, id) => {
							if (id !== projectId || ![userId, operatorId].includes(actor.id))
								throw new AppError(403, 'Denied', 'FORBIDDEN');
							return { exhibitionId: 1, status: 'PUBLISHED' };
						},
						wakeMaintenance: () => {},
					}),
				}),
				{ prefix: '/api/admin' },
			);
			await app.register(createBuildReviewController(createBuildReviewService(repo)), {
				prefix: '/api/admin',
			});
			await app.register(
				createFileAccessController(
					createFileAccessRepository(db),
					config,
					() => new Date(),
					async (bucket, key) => `http://protected.test/${bucket}/${mismatchedKey ? 'other.zip' : key}`,
					undefined, undefined, () => {
						if (bannedIp) throw new AppError(403, 'Blocked IP', 'FORBIDDEN');
					},
				),
				{ prefix: '/api' },
			);
		});
		afterAll(async () => {
			await app?.close();
			await database?.close();
		});
		const get = (path: string, sid = operatorSession) =>
			app.inject({
				url: '/api/admin' + path,
				headers: { origin, cookie: 'sid=' + sid },
			});
		const post = (path: string, payload: unknown, sid = operatorSession) =>
			app.inject({
				method: 'POST',
				url: path,
				headers: { origin, cookie: 'sid=' + sid },
				payload: payload as Record<string, unknown>,
			});
		const decide = (id: string, decision = 'APPROVED', reason = 'checked source') =>
			post(`/api/admin/build-reviews/${id}/decision`, {
				decision,
				reason,
				version: 1,
			});
		async function pending(submissionItemId?: string, kind: 'GAME' | 'WEBGL' = 'GAME') {
			// Earlier tests finish or cancel their active slot; each new generation has a unique immutable key.
			const id = randomUUID(),
				token = randomUUID();
			const session = await db.assetUploadSession.create({
				data: {
					id,
					projectId,
					userId,
					kind,
					state: 'VERIFYING',
					originalName: 'game.zip',
					totalBytes: 100n,
					partSizeBytes: 100,
					totalParts: 1,
					bucket: 'protected',
					objectKey: `protected/uploads/${id}/1/source.zip`,
					sourceIdentityAlgorithm: 'SHA256_BLOCK_MANIFEST_V1',
					sourceIdentity: 'a'.repeat(64),
					sourceIdentityBlockSizeBytes: 1048576,
					sourceIdentityBlockManifest: {},
					...(submissionItemId ? { submissionItemId } : {}),
					expiresAt: new Date(0),
					validationLeaseToken: token,
					validationLeaseUntil: new Date(Date.now() + 120000),
				},
			});
			expect(
				await repo.awaitReview({
					sessionId: id,
					generation: 1,
					sourceIdentity: session.sourceIdentity,
					token,
					inspection: kind === 'WEBGL'
						? { ...inspection, entryCandidates: ['start.html', 'help.html'] }
						: inspection,
				}),
			).toBe(true);
			return await db.buildReview.findUniqueOrThrow({
				where: { sessionId_generation: { sessionId: id, generation: 1 } },
			});
		}
		it('serializes empty/populated lists and detail, denies ordinary users, releases worker leases and ignores ordinary TTL', async () => {
			expect((await get('/build-reviews')).json()).toEqual({
				ok: true,
				data: [],
			});
			const row = await pending();
			const response = await get('/build-reviews');
			expect(response.statusCode).toBe(200);
			expect(response.json().data[0]).toMatchObject({
				id: row.id,
				totalBytes: 100,
				decision: 'PENDING',
			});
			expect(response.json().data[0]).not.toHaveProperty('inspection');
			expect((await get('/build-reviews/' + row.id)).json().data).toMatchObject({ id: row.id, inspection });
			expect((await get('/build-reviews', userSession)).statusCode).toBe(403);
			const uploadStatus = await get('/direct-asset-upload-sessions/' + row.sessionId, userSession);
			expect(uploadStatus.statusCode).toBe(200);
			expect(uploadStatus.json().data).toMatchObject({
				state: 'AWAITING_REVIEW',
				review: { id: row.id, decision: 'PENDING' },
			});

			const uploads = createAssetUploadRepository(db);
			expect(await uploads.claimVerifying('GAME', 1, randomUUID(), 120000)).toEqual([]);
			expect((await uploads.expireTimedOutSessions(20)).expired).toBe(0);
			expect(
				(
					await db.assetUploadSession.findUniqueOrThrow({
						where: { id: row.sessionId },
					})
				).validationLeaseToken,
			).toBeNull();
			expect((await decide(row.id)).statusCode).toBe(200);
			expect((await decide(row.id)).statusCode).toBe(200);
			expect((await decide(row.id, 'REJECTED')).statusCode).toBe(409);
			expect(
				(
					await db.assetUploadSession.findUniqueOrThrow({
						where: { id: row.sessionId },
					})
				).state,
			).toBe('VERIFYING');
			expect(await repo.approval(row.sessionId, 1, 'b'.repeat(64))).toBeNull();
			await db.assetUploadSession.update({
				where: { id: row.sessionId },
				data: { state: 'CANCELLED' },
			});
		});
		it('rechecks current OP role on source token issuance, renewal and each gateway byte request', async () => {
			const row = await pending();
			const url = `http://api.test/api/admin/build-reviews/${row.id}/download`;
			expect((await post('/api/file-access', { url }, userSession)).statusCode).toBe(403);
			try {
				mismatchedKey = true;
				expect((await post('/api/file-access', { url })).statusCode).toBe(403);
				mismatchedKey = false;
				bannedIp = true;
				expect((await post('/api/file-access', { url })).statusCode).toBe(403);
			} finally {
				mismatchedKey = bannedIp = false;
			}
			const source = await db.assetUploadSession.findUniqueOrThrow({ where: { id: row.sessionId } });
			expect((await post('/api/file-access', { url: 'http://protected.test/protected/' + source.objectKey })).statusCode).toBe(403);
			const issued = await post('/api/file-access', { url });
			expect(issued.statusCode).toBe(200);
			const grant = issued.json().data;
			const gateway = () =>
				app.inject({
					url: '/api/internal/file-access',
					headers: {
						'x-pcu-gateway-secret': config.FILE_GATEWAY_SECRET,
						'x-pcu-file-kind': 'protected',
						'x-pcu-file-uri': new URL(grant.url).pathname,
					},
				});
			expect((await gateway()).statusCode).toBe(204);
			try {
				bannedIp = true;
				expect((await gateway()).statusCode).toBe(403);
				expect((await post(`/api/file-access/${grant.token}/renew`, undefined)).statusCode).toBe(403);
			} finally {
				bannedIp = false;
			}
			expect((await post(`/api/file-access/${grant.token}/renew`, undefined)).statusCode).toBe(200);
			await db.user.update({
				where: { id: operatorId },
				data: { role: 'USER' },
			});
			expect((await gateway()).statusCode).toBe(403);
			expect((await post(`/api/file-access/${grant.token}/renew`, undefined)).statusCode).toBe(403);
			expect((await decide(row.id)).statusCode).toBe(403);
			await db.user.update({
				where: { id: operatorId },
				data: { role: 'OPERATOR' },
			});
			expect((await decide(row.id, 'REJECTED')).statusCode).toBe(200);
			expect((await gateway()).statusCode).toBe(403);
			const session = await db.assetUploadSession.findUniqueOrThrow({
				where: { id: row.sessionId },
			});
			expect(
				await db.orphanObject.count({
					where: { storageKey: session.objectKey },
				}),
			).toBe(1);
		});
		it('serializes competing decisions and cancellation; pending sources remain cancellable', async () => {
			const row = await pending();
			const responses = await Promise.all([decide(row.id), decide(row.id, 'REJECTED')]);
			expect(responses.map((r) => r.statusCode).sort()).toEqual([200, 409]);
			await db.assetUploadSession.update({
				where: { id: row.sessionId },
				data: { state: 'CANCELLED' },
			});
			const next = await pending();
			const uploads = createAssetUploadRepository(db);
			expect((await uploads.cancel(next.sessionId, userId)).cancelled).toBe(true);
			expect((await decide(next.id)).statusCode).toBe(409);
			expect((await db.buildReview.findUniqueOrThrow({ where: { id: next.id } })).decision).toBe('CANCELLED');
		});
		it.each(['GAME', 'WEBGL'] as const)('only reclaims approved %s sources with review support enabled', async (kind) => {
			const row = await pending(undefined, kind);
			const path = '/api/admin/build-reviews/' + row.id + '/decision';
			const decision = { decision: 'APPROVED', reason: 'checked source', version: 1,
				...(kind === 'WEBGL' ? { entryPath: 'start.html' } : {}) };
			if (kind === 'WEBGL') {
				expect((await decide(row.id)).statusCode).toBe(409);
				expect((await post(path, { ...decision, entryPath: 'other.html' })).statusCode).toBe(409);
			}
			expect((await post(path, decision)).statusCode).toBe(200);
			expect((await post(path, decision)).statusCode).toBe(200);
			expect(await repo.approval(row.sessionId, 1, 'b'.repeat(64))).toBeNull();
			expect(await repo.approval(row.sessionId, 2, row.sourceIdentity)).toBeNull();
			expect(await repo.approval(row.sessionId, 1, row.sourceIdentity)).toMatchObject({
				entryPath: kind === 'WEBGL' ? 'start.html' : null,
			});
			const claim = (buildPackageReviewEnabled: boolean) => kind === 'GAME'
				? createAssetUploadRepository(db, { buildPackageReviewEnabled }).claimVerifying(kind, 1, randomUUID(), 120000)
				: createWebglProcessingRepository(db, { buildPackageReviewEnabled }).claimVerifyingWebglSessions({
					kind, limit: 1, claimToken: randomUUID(), leaseUntil: new Date(Date.now() + 120000),
				});
			expect(await claim(false)).toHaveLength(0);
			expect(await claim(true)).toHaveLength(1);
			await db.assetUploadSession.update({ where: { id: row.sessionId }, data: { state: 'CANCELLED' } });
		});
		it('holds the real GAME worker output until an HTTP approval and re-reads the original before creating an asset', async () => {
			const id = randomUUID();
			const archive = makeZip([{ name: 'game', data: nativeElfFixture() }]);
			const source = validationSession(archive);
			const key = 'protected/uploads/' + id + '/1/source.zip';
			const { exhibitionId } = await db.project.findUniqueOrThrow({ where: { id: projectId } });
			const project = await db.project.create({ data: {
				exhibitionId, creatorId: userId, slug: randomUUID(), title: 'Worker review fixture', status: 'PUBLISHED',
			} });
			await db.exhibition.update({ where: { id: exhibitionId }, data: { isModificationEnabled: true } });
			await db.assetUploadSession.create({ data: {
				id, projectId: project.id, userId, kind: 'GAME', state: 'VERIFYING', originalName: 'game.zip',
				bucket: 'protected', objectKey: key, totalBytes: source.totalBytes, partSizeBytes: archive.length, totalParts: 1,
				sourceIdentityAlgorithm: source.sourceIdentityAlgorithm, sourceIdentity: source.sourceIdentity,
				sourceIdentityBlockSizeBytes: source.sourceIdentityBlockSizeBytes,
				sourceIdentityBlockManifest: String(source.sourceIdentityBlockManifest),
				expiresAt: new Date(0), completedAt: new Date(),
			} });
			const root = await mkdtemp(join(tmpdir(), 'pcu-game-review-'));
			const reads: string[] = [], errors: unknown[] = [];
			const worker = createGameUploadValidationWorker({
				repository: createAssetUploadRepository(db, { buildPackageReviewEnabled: true }), reviews: repo,
				storage: { stream: async (_bucket, objectKey) => {
					reads.push(objectKey);
					return { size: archive.length, body: Readable.from([archive]) };
				} },
				ids: { next: randomUUID }, tempRoot: root, tempDiskBudgetBytes: 1048576,
				logger: { error: error => errors.push(error) }, wakeDeletionWorker: () => {},
			});
			try {
				expect(await worker.runPass()).toMatchObject({ claimed: 1, awaitingReview: 1, ready: 0 });
				const result = await get('/build-reviews?projectId=' + project.id);
				expect(result.json().data).toHaveLength(1);
				const review = result.json().data[0];
				expect(review).toMatchObject({ sessionId: id, decision: 'PENDING' });
				expect(await db.asset.count({ where: { projectId: project.id } })).toBe(0);
				expect(await worker.runPass()).toMatchObject({ claimed: 0 });
				expect((await decide(review.id)).statusCode).toBe(200);
				const approved = await worker.runPass();
				expect(errors).toEqual([]);
				expect(approved).toMatchObject({ claimed: 1, ready: 1 });
				expect(await worker.runPass()).toMatchObject({ claimed: 0 });
				expect(reads).toEqual([key, key]);
				const asset = await db.asset.findFirstOrThrow({ where: { projectId: project.id }, include: { representations: true } });
				expect(asset).toMatchObject({ status: 'READY', kind: 'GAME', representations: [{ objectKey: key, state: 'READY' }] });
				expect(await readdir(root)).toEqual([]);
			} finally {
				await rm(root, { recursive: true, force: true });
			}
		});
		it('keeps an ambiguous web game private and carries the approved Korean entry through publication planning', async () => {
			const { exhibitionId } = await db.project.findUniqueOrThrow({ where: { id: projectId } });
			const project = await db.project.create({ data: {
				exhibitionId, creatorId: userId, slug: randomUUID(), title: 'Web review fixture', status: 'DRAFT',
			} });
			await db.exhibition.update({ where: { id: exhibitionId }, data: { isModificationEnabled: true } });
			const submission = await db.projectSubmission.create({
				data: { projectId: project.id, actorId: userId, items: {
					create: { kind: 'WEBGL', slot: 'webgl', clientToken: 'w'.repeat(32) },
				} },
				include: { items: true },
			});
			const archive = makeZip([
				{ name: '배포/index.html', data: '<canvas></canvas>' },
				{ name: '배포/게임 시작.html', data: '<canvas></canvas><script src="play.js"></script>' },
				{ name: '배포/play.js', data: 'document.querySelector("canvas").getContext("2d")' },
			]);
			const source = validationSession(archive);
			const id = randomUUID(), key = 'protected/uploads/' + id + '/1/source.zip';
			const asset = await db.asset.create({
				data: {
					projectId: project.id, kind: 'WEBGL', status: 'VERIFYING', originalName: 'web.zip',
					representations: { create: {
						role: 'WEBGL_SOURCE', state: 'VERIFYING', bucket: 'protected', objectKey: key, sizeBytes: source.totalBytes,
						mimeType: 'application/zip', sourceIdentity: source.sourceIdentity, sourceIdentityAlgorithm: source.sourceIdentityAlgorithm,
					} },
				}, include: { representations: true },
			});
			await db.assetUploadSession.create({ data: {
				id, projectId: project.id, userId, kind: 'WEBGL', state: 'VERIFYING', originalName: 'web.zip',
				bucket: 'protected', objectKey: key, totalBytes: source.totalBytes, partSizeBytes: archive.length, totalParts: 1,
				sourceIdentityAlgorithm: source.sourceIdentityAlgorithm, sourceIdentity: source.sourceIdentity,
				sourceIdentityBlockSizeBytes: source.sourceIdentityBlockSizeBytes, sourceIdentityBlockManifest: String(source.sourceIdentityBlockManifest),
				expiresAt: new Date(0), completedAt: new Date(), resultAssetId: asset.id, resultRepresentationId: asset.representations[0]!.id,
				submissionItemId: submission.items[0]!.id,
			} });
			const tempRoot = await mkdtemp(join(tmpdir(), 'pcu-web-review-'));
			const repository = createWebglProcessingRepository(db, { buildPackageReviewEnabled: true });
			const errors: unknown[] = [], objects = new Map<string, { bytes: Buffer; mimeType: string }>();
			const ids = { next: randomUUID };
			const processor = createWebglProcessingProcessor({
				repository, reviews: repo, ids, publicBucket: 'public', protectedBucket: 'protected', tempRoot,
				physicalArchiveByteLimit: 1048576, diskBudget: createWebglTempDiskBudget(1048576),
				storage: { openSource: async () => ({ body: Readable.from([archive]), sizeBytes: archive.length }) },
				uploader: {
					async put({ bucket, objectKey, body, contentType }) {
						expect(bucket).toBe('protected');
						const chunks: Buffer[] = [];
						for await (const chunk of body) chunks.push(Buffer.from(chunk));
						objects.set(objectKey, { bytes: Buffer.concat(chunks), mimeType: contentType });
					},
					async head({ objectKey }) {
						const item = objects.get(objectKey);
						return item ? {
							sizeBytes: item.bytes.length, mimeType: item.mimeType, etag: null,
							checksumSha256: createHash('sha256').update(item.bytes).digest('hex'),
						} : null;
					},
				},
				logger: { warn: error => errors.push(error) },
			});
			const worker = createWebglProcessingWorker({
				repository, processor, ids, clock: { now: () => new Date() }, logger: { error: error => errors.push(error) },
				options: { concurrency: 1, leaseMs: 120000, heartbeatMs: 30000 },
			});
			try {
				expect(await worker.runPass()).toMatchObject({ claimed: 1, awaitingReview: 1, ready: 0 });
				expect(objects.size).toBe(0);
				expect(await db.webglDeployment.count({ where: { projectId: project.id } })).toBe(0);
				const review = await db.buildReview.findFirstOrThrow({ where: { sessionId: id } });
				expect((await post('/api/admin/build-reviews/' + review.id + '/decision', {
					decision: 'APPROVED', entryPath: '배포/게임 시작.html', version: 1, reason: '파일 확인',
				})).statusCode).toBe(200);
				const completed = await worker.runPass();
				expect(errors).toEqual([]);
				expect(completed).toMatchObject({ claimed: 1, ready: 1 });
				const deployment = await db.webglDeployment.findFirstOrThrow({ where: { projectId: project.id } });
				expect(deployment.stagingEntryObjectKey).toBe(deployment.stagingPrefix + '게임 시작.html');
				expect(objects.get(deployment.stagingEntryObjectKey!)?.mimeType).toContain('text/html');
				expect(deployment.objectManifest).toBeNull();
				expect((await db.project.findUniqueOrThrow({ where: { id: project.id } })).currentWebglDeploymentId).toBeNull();
				const plan = createProjectPublicationPlan({
					projectId: project.id, submissionId: submission.id, protectedBucket: 'protected', publicBucket: 'public',
					representations: [], webglDeployments: [deployment],
				});
				expect(plan.webglDeployments[0]).toMatchObject({
					entryObjectKey: deployment.publicPrefix + '게임 시작.html', publicManifest: { generalWeb: true },
				});
				expect((await db.projectSubmissionItem.findUniqueOrThrow({ where: { id: submission.items[0]!.id } })).state).toBe('READY');
				expect(await readdir(tempRoot)).toEqual([]);
			} finally {
				await rm(tempRoot, { recursive: true, force: true });
			}
		});
		it('keeps submission items VERIFYING while the upload awaits review', async () => {
			const previous = await db.project.findUniqueOrThrow({
				where: { id: projectId },
			});
			projectId = (
				await db.project.create({
					data: {
						exhibitionId: previous.exhibitionId,
						creatorId: userId,
						slug: randomUUID(),
						title: 'Draft review fixture',
						status: 'DRAFT',
					},
				})
			).id;
			const submission = await db.projectSubmission.create({
				data: {
					projectId,
					actorId: userId,
					items: {
						create: { kind: 'GAME', slot: 'game', clientToken: 'x'.repeat(32) },
					},
				},
				include: { items: true },
			});
			const item = submission.items[0]!;
			const row = await pending(item.id);
			expect(
				(
					await db.projectSubmissionItem.findUniqueOrThrow({
						where: { id: item.id },
					})
				).state,
			).toBe('VERIFYING');
			expect((await db.project.findUniqueOrThrow({ where: { id: projectId } })).status).toBe('DRAFT');
			expect((await decide(row.id)).statusCode).toBe(200);
			expect(
				(
					await db.projectSubmissionItem.findUniqueOrThrow({
						where: { id: item.id },
					})
				).state,
			).toBe('VERIFYING');
			await db.assetUploadSession.update({
				where: { id: row.sessionId },
				data: { state: 'CANCELLED' },
			});
		});
	},
);
