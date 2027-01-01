import { createHash, randomUUID } from 'node:crypto';
import Fastify, { type FastifyInstance } from 'fastify';
import cookie from '@fastify/cookie';
import { serializerCompiler, validatorCompiler } from '@fastify/type-provider-zod';
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { DirectAssetUploadCreationLookupSchema, DirectAssetUploadCreationSchema } from '@pcu/contracts';
import { createPrismaClientForDatabase } from '../lib/prisma-client.js';
import type { PrismaClient } from '../generated/prisma/client.js';
import { createIsolatedMigratedDatabase } from './helpers/isolated-migrated-database.js';
import { registerAuth } from '../plugins/auth.js';
import { AppError, forbidden } from '../shared/errors.js';
import { registerRouteSchemas } from '../shared/http-route-schemas.js';
import { createAssetUploadController } from '../modules/asset-upload/controller.js';
import { createAssetUploadRepository } from '../modules/asset-upload/repository.js';
import { createAssetUploadService } from '../modules/asset-upload/service.js';
import { createAssetUploadRecoveryService } from '../modules/asset-upload/recovery.service.js';
import { createProjectAccessRepository } from '../modules/admin/project-access.repository.js';
import { createProjectAccessService } from '../modules/admin/project-access.service.js';
import { createProjectCrudRepository } from '../modules/admin/project/crud.repository.js';
import { getProjectDetail } from '../modules/admin/project/service.js';
import { createProjectSerializer } from '../modules/admin/project/serializer.js';
import { SOURCE_IDENTITY_BLOCK_SIZE_BYTES, sourceIdentityRoot } from '../modules/admin/game-upload/source-identity.js';
import type { AssetUploadRepository } from '../modules/asset-upload/ports.js';

const enabled = process.env['RUN_POSTGRES_INTEGRATION'] === 'true';
const origin = 'http://localhost:5173';
const digest = createHash('sha256').update('fixture').digest('hex');
function body() {
	return {
		clientUploadId: randomUUID(), originalName: 'fixture.zip', totalBytes: 7,
		sourceIdentityAlgorithm: 'SHA256_BLOCK_MANIFEST_V1' as const,
		sourceIdentity: sourceIdentityRoot(7, SOURCE_IDENTITY_BLOCK_SIZE_BYTES, [digest]),
		sourceIdentityBlockSizeBytes: SOURCE_IDENTITY_BLOCK_SIZE_BYTES,
		sourceIdentityBlockDigests: [digest],
	};
}

describe.runIf(enabled)('durable direct upload creation HTTP contract (real PostgreSQL, injected storage faults)', () => {
	let database: Awaited<ReturnType<typeof createIsolatedMigratedDatabase>>;
	let db: PrismaClient;
	let repository: AssetUploadRepository;
	let app: FastifyInstance;
	let actorId: number;
	let otherId: number;
	let exhibitionId: number;
	let headers: { cookie: string; origin: string };
	let otherHeaders: typeof headers;
	const apps: FastifyInstance[] = [];
	const uploads = new Map<string, { key: string; uploadId: string; initiated: Date }>();
	// Storage is deliberately independent of the DB: accept-then-throw and DB
	// commit-then-throw expose the same ambiguous boundaries as remote services.
	const storage = {
		createMultipart: vi.fn(async (_bucket: string, key: string): Promise<string> => {
			const uploadId = randomUUID();
			uploads.set(uploadId, { key, uploadId, initiated: new Date(Date.now() - 3600000) });
			return uploadId;
		}),
		listParts: vi.fn(async () => []),
		completeMultipart: vi.fn(async () => {}),
		head: vi.fn(async () => null),
		abortMultipart: vi.fn(async () => {}),
		listMultipartUploads: vi.fn(async () => [...uploads.values()]),
	};

	async function createApp(overrides: Partial<AssetUploadRepository> = {}) {
		const instance = Fastify();
		apps.push(instance);
		instance.setValidatorCompiler(validatorCompiler);
		instance.setSerializerCompiler(serializerCompiler);
		await instance.register(cookie);
		await registerAuth(instance, {
			config: { SESSION_COOKIE_NAME: 'sid', SESSION_IDLE_MS: 3600000, SESSION_TOUCH_MIN_INTERVAL_MS: 3600000,
				COOKIE_SECURE: false, COOKIE_SAME_SITE: 'lax', CORS_ALLOWED_ORIGINS: [origin] },
			clock: { now: () => new Date() }, logger: instance.log,
			sessions: {
				find: id => db.authSession.findUnique({ where: { id }, include: { user: true } }),
				delete: async id => { await db.authSession.delete({ where: { id } }); },
				touch: async (id, at) => { await db.authSession.update({ where: { id }, data: { lastSeenAt: at } }); },
			},
		});
		instance.setErrorHandler((error, _request, reply) => {
			reply.status(error instanceof AppError ? error.statusCode : error instanceof Error && 'validation' in error ? 400 : 500)
				.send({ ok: false, error: { code: error instanceof AppError ? error.code : 'INTERNAL_ERROR', message: error instanceof Error ? error.message : 'Error' } });
		});
		const access = createProjectAccessService(createProjectAccessRepository(db));
		const service = createAssetUploadService({
			repository: { ...repository, ...overrides }, storage,
			partSigner: { presignUploadPart: async () => 'https://storage.test/part' },
			clock: { now: () => new Date() }, ids: { next: randomUUID },
			config: { bucket: 'protected', sessionTtlMs: 60000, partSizeBytes: 5, partUrlTtlSeconds: 60, partUrlRefreshMax: 10, maxBytesFor: () => 1000 },
			authorizeProjectWrite: (actor, id) => access.loadProjectForUpload(actor as Parameters<typeof access.loadProjectForUpload>[0], id),
			authorizeExhibitionWrite: async actor => { if (!['ADMIN', 'OPERATOR'].includes(actor.role)) throw forbidden(); },
			wakeMaintenance() {},
		});
		registerRouteSchemas(instance);
		await instance.register(createAssetUploadController({ service }), { prefix: '/api/admin' });
		await instance.ready();
		return instance;
	}

	beforeAll(async () => {
		database = await createIsolatedMigratedDatabase(process.env['DATABASE_URL']!);
		db = database.createClient();
		repository = createAssetUploadRepository(db);
		await db.storageBucket.upsert({ where: { bucket: 'protected' }, update: {}, create: { bucket: 'protected', visibility: 'PROTECTED' } });
		actorId = (await db.user.create({ data: { googleSub: randomUUID(), email: `${randomUUID()}@example.test`, role: 'ADMIN' } })).id;
		otherId = (await db.user.create({ data: { googleSub: randomUUID(), email: `${randomUUID()}@example.test`, role: 'ADMIN' } })).id;
		for (const id of [actorId, otherId]) {
			const session = await db.authSession.create({ data: { userId: id, expiresAt: new Date(Date.now() + 3600000) } });
			if (id === actorId) headers = { cookie: `sid=${session.id}`, origin };
			else otherHeaders = { cookie: `sid=${session.id}`, origin };
		}
		exhibitionId = (await db.exhibition.create({ data: { year: 2097, title: randomUUID() } })).id;
		app = await createApp();
	}, 60000);
	beforeEach(() => { vi.clearAllMocks(); uploads.clear(); });
	afterAll(async () => {
		try { await Promise.all(apps.map(instance => instance.close())); }
		finally { await database?.close(); }
	});

	async function project() {
		return db.project.create({ data: { exhibitionId, creatorId: actorId, slug: randomUUID(), title: 'Upload recovery', status: 'PUBLISHED' } });
	}
	function post(projectId: number, payload: ReturnType<typeof body> & { expectedPosterAssetId?: number | null } = body(), instance = app, kind = 'game', actorHeaders = headers) {
		return instance.inject({ method: 'POST', url: '/api/admin/direct-asset-upload-sessions', headers: actorHeaders,
			payload: { ...payload, owner: { type: 'PROJECT', id: projectId }, kind: kind.toUpperCase() } });
	}
	function lookup(clientUploadId: string, instance = app, actorHeaders = headers) {
		return instance.inject({ method: 'GET', url: `/api/admin/direct-asset-upload-creations/${clientUploadId}`, headers: actorHeaders });
	}
	async function expireAndRecover(sessionId: string) {
		await db.assetUploadSession.update({ where: { id: sessionId }, data: { expiresAt: new Date(0) } });
		return createAssetUploadRecoveryService({ repository, storage, clock: { now: () => new Date() }, ids: { next: randomUUID }, logger: app.log, wakeMaintenance() {}, bucket: 'protected' }).recover();
	}

	it.each(['game', 'webgl', 'video', 'image', 'poster', 'document', 'attachment'])('recovers a lost successful %s create response across service instances', async kind => {
		const p = await project();
		const payload = body();
		const first = await post(p.id, payload, app, kind);
		expect(first.statusCode, first.body).toBe(201);
		const created = DirectAssetUploadCreationSchema.parse(first.json().data);
		expect(created).toMatchObject({ clientUploadId: payload.clientUploadId, kind: kind.toUpperCase(), state: 'UPLOADING' });
		const restarted = await createApp();
		const retry = await post(p.id, payload, restarted, kind);
		expect(retry.statusCode, retry.body).toBe(201);
		expect(retry.json().data).toEqual(created);
		const observed = await lookup(payload.clientUploadId, restarted);
		expect(observed.statusCode, observed.body).toBe(200);
		expect(DirectAssetUploadCreationLookupSchema.parse(observed.json().data)).toEqual({ status: 'OBSERVED', session: created });
		expect(storage.createMultipart).toHaveBeenCalledOnce();
		expect(await db.assetUploadSession.count({ where: { userId: actorId, clientUploadId: payload.clientUploadId } })).toBe(1);
	});

	it.each(['game', 'webgl', 'video', 'image', 'poster', 'document', 'attachment'])(
		'reuses a %s upload reservation when the page updates during the release', async kind => {
			const p = await project();
			const payload = body();
			const url = `/api/admin/projects/${p.id}/direct-${kind}-upload-sessions`;
			const previous = await app.inject({ method: 'POST', url, headers, payload });
			expect(previous.statusCode, previous.body).toBe(201);
			const current = await post(p.id, payload, app, kind);
			expect(current.statusCode, current.body).toBe(201);
			expect(current.json().data).toEqual(previous.json().data);
			expect(storage.createMultipart).toHaveBeenCalledOnce();
		},
	);

	it.each(['image', 'poster'])('binds the previous exhibition %s URL to its owner and type', async kind => {
		const payload = { ...body(), declaredMimeType: 'image/png', originalName: 'award.png' };
		const url = `/api/admin/exhibitions/${exhibitionId}/direct-${kind}-upload-sessions`;
		const owner = { type: 'EXHIBITION', id: exhibitionId };
		for (const extra of [{ owner }, { kind: 'GAME' }, { clientUploadId: undefined }]) {
			const invalid = await app.inject({ method: 'POST', url, headers, payload: { ...payload, ...extra } });
			expect(invalid.statusCode).toBe(400);
		}
		expect(storage.createMultipart).not.toHaveBeenCalled();
		const current = await app.inject({ method: 'POST', url: '/api/admin/direct-asset-upload-sessions',
			headers, payload: { ...payload, owner, kind: kind.toUpperCase() } });
		expect(current.statusCode, current.body).toBe(201);
		const previous = await app.inject({ method: 'POST', url, headers, payload });
		expect(previous.statusCode, previous.body).toBe(201);
		expect(previous.json().data).toEqual(current.json().data);
		expect(storage.createMultipart).toHaveBeenCalledOnce();
		await db.assetUploadSession.update({ where: { id: current.json().data.sessionId }, data: { state: 'CANCELLED' } });
	});

	it('validates the shared creation and signing bodies before reserving storage', async () => {
		const p = await project();
		const payload = { ...body(), owner: { type: 'PROJECT', id: p.id }, kind: 'GAME' };
		const url = '/api/admin/direct-asset-upload-sessions';
		for (const invalid of [{ clientUploadId: undefined }, { owner: undefined }, { kind: 'AUDIO' }, { projectId: p.id }]) {
			const response = await app.inject({ method: 'POST', url, headers, payload: { ...payload, ...invalid } });
			expect(response.statusCode, response.body).toBe(400);
		}
		expect(storage.createMultipart).not.toHaveBeenCalled();
		const created = await app.inject({ method: 'POST', url, headers, payload });
		expect(created.statusCode, created.body).toBe(201);
		const sessionUrl = url + '/' + created.json().data.sessionId;
		for (const [path, parts] of [['part-urls', []], ['complete', [{ partNumber: 1, sizeBytes: 5 }]]] as const) {
			const response = await app.inject({ method: 'POST', url: sessionUrl + '/' + path, headers, payload: { generation: 1, parts } });
			expect(response.statusCode, response.body).toBe(400);
		}
		expect(storage.completeMultipart).not.toHaveBeenCalled();
	});

	it('keeps future UTC upload deadlines live on connections that start in Korea time', async () => {
		const url = new URL(database.url);
		url.searchParams.set('options', url.searchParams.get('options') + ' -c timezone=Asia/Seoul');
		const regional = createPrismaClientForDatabase(url.toString());
		try {
			const p = await project();
			const response = await post(p.id);
			expect(response.statusCode, response.body).toBe(201);
			const rows = await regional.$queryRaw<Array<{ live: boolean }>>`
				SELECT "expires_at" > clock_timestamp() AS live FROM "asset_upload_sessions"
				WHERE "id" = ${response.json().data.sessionId}`;
			expect(rows).toEqual([{ live: true }]);
		} finally {
			await regional.$disconnect();
		}
	});

	it('converges concurrent creates while the first S3 call is still in flight', async () => {
		const p = await project();
		const payload = body();
		let release!: (id: string) => void;
		let entered!: () => void;
		const inStorage = new Promise<void>(resolve => { entered = resolve; });
		storage.createMultipart.mockImplementationOnce(async () => { entered(); return new Promise<string>(resolve => { release = resolve; }); });
		const first = post(p.id, payload).then(response => response);
		await inStorage;
		try {
			const concurrent = await post(p.id, payload, await createApp());
			expect(concurrent.statusCode, concurrent.body).toBe(201);
			expect(concurrent.json().data.state).toBe('ALLOCATING');
			expect((await lookup(payload.clientUploadId)).json().data.session.state).toBe('ALLOCATING');
			release('one-upload');
			const allocated = await first;
			expect(allocated.json().data).toMatchObject({ sessionId: concurrent.json().data.sessionId, state: 'UPLOADING' });
			expect(storage.createMultipart).toHaveBeenCalledOnce();
		} finally { release('one-upload'); await first; }
	});

	it('serializes two requests racing before either reservation exists', async () => {
		const p = await project();
		const payload = body();
		const responses = await Promise.all([post(p.id, payload), post(p.id, payload, await createApp())]);
		for (const response of responses) expect(response.statusCode, response.body).toBe(201);
		expect(responses[0]!.json().data.sessionId).toBe(responses[1]!.json().data.sessionId);
		expect(storage.createMultipart).toHaveBeenCalledOnce();
	});

	it('rejects key reuse for changed name, MIME, content, kind, owner or submission values', async () => {
		const p = await project();
		const payload = body();
		expect((await post(p.id, payload)).statusCode).toBe(201);
		const alternateDigest = 'a'.repeat(64);
		const variants = [
			{ ...payload, originalName: 'changed.zip' },
			{ ...payload, declaredMimeType: 'application/octet-stream' },
			{ ...payload, sourceIdentityBlockDigests: [alternateDigest], sourceIdentity: sourceIdentityRoot(7, SOURCE_IDENTITY_BLOCK_SIZE_BYTES, [alternateDigest]) },
			{ ...payload, totalBytes: 8, sourceIdentity: sourceIdentityRoot(8, SOURCE_IDENTITY_BLOCK_SIZE_BYTES, [digest]) },
			{ ...payload, submissionItem: { id: randomUUID(), clientToken: 't'.repeat(32) } },
		];
		for (const variant of variants) {
			const response = await post(p.id, variant);
			expect(response.statusCode, response.body).toBe(409);
			expect(response.json().error.code).toBe('IDEMPOTENCY_CONFLICT');
		}
		for (const response of [await post(p.id, payload, app, 'video'), await post((await project()).id, payload)]) {
			expect(response.statusCode, response.body).toBe(409);
			expect(response.json().error.code).toBe('IDEMPOTENCY_CONFLICT');
		}
		expect(storage.createMultipart).toHaveBeenCalledOnce();
	});

	it('rejects one of two simultaneous different requests using the same identity', async () => {
		const payload = body();
		const p = await project();
		const responses = await Promise.all([
			post(p.id, payload), post(p.id, { ...payload, originalName: 'different.zip' }, await createApp()),
		]);
		expect(responses.map(response => response.statusCode).sort()).toEqual([201, 409]);
		expect(responses.find(response => response.statusCode === 409)!.json().error.code).toBe('IDEMPOTENCY_CONFLICT');
		expect(storage.createMultipart).toHaveBeenCalledOnce();
	});

	it('recovers exhibition and voting posters and binds the vote to the request identity', async () => {
		const votes = await Promise.all([1, 2].map(() => db.exhibitionVote.create({ data: {
			exhibitionId, title: randomUUID(), guidance: '', maxSelections: 1,
		} })));
		for (const vote of [undefined, votes[0]]) {
			const payload = { ...body(), owner: { type: 'EXHIBITION', id: exhibitionId }, kind: 'POSTER', ...(vote ? { voteId: vote.id } : {}) };
			const url = '/api/admin/direct-asset-upload-sessions';
			const first = await app.inject({ method: 'POST', url, headers, payload });
			expect(first.statusCode, first.body).toBe(201);
			const retry = await (await createApp()).inject({ method: 'POST', url, headers, payload });
			expect(retry.statusCode, retry.body).toBe(201);
			expect(retry.json().data).toEqual(first.json().data);
			expect((await lookup(payload.clientUploadId)).json().data.session).toEqual(first.json().data);
			const changedVote = await app.inject({ method: 'POST', url, headers, payload: { ...payload, voteId: votes[1]!.id } });
			expect(changedVote.statusCode, changedVote.body).toBe(409);
			expect(changedVote.json().error.code).toBe('IDEMPOTENCY_CONFLICT');
			await db.assetUploadSession.update({ where: { id: first.json().data.sessionId }, data: { state: 'CANCELLED' } });
		}
		expect(storage.createMultipart).toHaveBeenCalledTimes(2);
	});

	it('isolates IDs by user even for another administrator with owner access', async () => {
		const payload = body();
		const created = await post((await project()).id, payload);
		expect(created.statusCode, created.body).toBe(201);
		const absent = await lookup(payload.clientUploadId, app, otherHeaders);
		expect(absent.statusCode, absent.body).toBe(200);
		expect(absent.json().data).toEqual({ status: 'NOT_OBSERVED', clientUploadId: payload.clientUploadId });
		const own = await post((await project()).id, payload, app, 'game', otherHeaders);
		expect(own.statusCode, own.body).toBe(201);
		expect(own.json().data.sessionId).not.toBe(created.json().data.sessionId);
	});

	it('rechecks current permissions for lookup and replay, and requires authentication', async () => {
		const p = await project();
		const payload = body();
		expect((await post(p.id, payload)).statusCode).toBe(201);
		try {
			await db.user.update({ where: { id: actorId }, data: { role: 'USER' } });
			await db.exhibition.update({ where: { id: exhibitionId }, data: { isModificationEnabled: false } });
			expect((await lookup(payload.clientUploadId)).statusCode).toBe(403);
			expect((await post(p.id, payload)).statusCode).toBe(403);
			expect((await app.inject({ method: 'GET', url: `/api/admin/direct-asset-upload-creations/${payload.clientUploadId}` })).statusCode).toBe(401);
		} finally {
			await db.user.update({ where: { id: actorId }, data: { role: 'ADMIN' } });
			await db.exhibition.update({ where: { id: exhibitionId }, data: { isModificationEnabled: true } });
		}
	});

	it('keeps point-in-time absence and temporary lookup failure distinct from failure', async () => {
		const payload = body();
		const absent = await lookup(payload.clientUploadId);
		expect(DirectAssetUploadCreationLookupSchema.parse(absent.json().data)).toEqual({ status: 'NOT_OBSERVED', clientUploadId: payload.clientUploadId });
		const unavailable = await createApp({ findByClientUploadId: async () => { throw new Error('DB unavailable'); } });
		const failedRead = await lookup(payload.clientUploadId, unavailable);
		expect(failedRead.statusCode).toBe(500);
		expect(failedRead.json()).not.toHaveProperty('data');
		expect((await post((await project()).id, payload)).statusCode).toBe(201);
		expect((await lookup(payload.clientUploadId)).json().data.status).toBe('OBSERVED');
	});

	it.each(['READY', 'REJECTED', 'CANCELLED', 'EXPIRED'] as const)('retains %s and requires a new identity for another upload', async state => {
		const p = await project();
		const payload = body();
		const created = await post(p.id, payload);
		const sessionId = created.json().data.sessionId;
		await db.assetUploadSession.update({ where: { id: sessionId }, data: { state } });
		expect((await post(p.id, payload)).json().data).toMatchObject({ sessionId, state });
		expect((await lookup(payload.clientUploadId)).json().data.session).toMatchObject({ sessionId, state });
		const next = await post(p.id, { ...payload, clientUploadId: randomUUID() });
		expect(next.statusCode, next.body).toBe(201);
		expect(next.json().data.sessionId).not.toBe(sessionId);
		expect(storage.createMultipart).toHaveBeenCalledTimes(2);
	});

	it('observes completion and validation in progress without allocating again', async () => {
		const p = await project();
		const payload = body();
		const first = await post(p.id, payload);
		for (const state of ['COMPLETING', 'VERIFYING'] as const) {
			await db.assetUploadSession.update({ where: { id: first.json().data.sessionId }, data: { state } });
			expect((await post(p.id, payload)).json().data.state).toBe(state);
			expect((await lookup(payload.clientUploadId)).json().data.session.state).toBe(state);
		}
		expect(storage.createMultipart).toHaveBeenCalledOnce();
	});

	it('cleans accepted-but-unacknowledged S3 allocation and replays its durable failure', async () => {
		const p = await project();
		const payload = body();
		storage.createMultipart.mockImplementationOnce(async (_bucket, key) => {
			const uploadId = randomUUID();
			uploads.set(uploadId, { key, uploadId, initiated: new Date(0) });
			throw new Error('S3 accepted; response lost');
		});
		expect((await post(p.id, payload)).statusCode).toBe(503);
		const retry = await post(p.id, payload);
		expect(retry.statusCode, retry.body).toBe(201);
		expect(retry.json().data.state).toBe('REJECTED');
		const recovery = await expireAndRecover(retry.json().data.sessionId);
		expect(recovery.inventoryQueued).toBe(1);
		const task = await db.multipartAbortTask.findFirst({ where: { uploadId: [...uploads.keys()][0]! } });
		expect(task).toMatchObject({ storageKey: [...uploads.values()][0]!.key });
		expect(storage.createMultipart).toHaveBeenCalledOnce();
	});

	it.each(['before-s3', 'after-s3', 'after-db-commit'] as const)('recovers process loss at %s without repeating the external create', async boundary => {
		const p = await project();
		const payload = body();
		const interrupted = await createApp(boundary === 'before-s3' ? {
			createAllocating: async input => { await repository.createAllocating(input); throw new Error('process stopped after reservation'); },
		} : {
			setAllocated: async (...args) => {
				if (boundary === 'after-db-commit') await repository.setAllocated(...args);
				throw new Error('process stopped before returning allocation result');
			},
		});
		expect((await post(p.id, payload, interrupted)).statusCode).toBe(500);
		const retry = await post(p.id, payload, await createApp());
		expect(retry.statusCode, retry.body).toBe(201);
		expect(retry.json().data.state).toBe(boundary === 'after-db-commit' ? 'UPLOADING' : 'ALLOCATING');
		expect(storage.createMultipart).toHaveBeenCalledTimes(boundary === 'before-s3' ? 0 : 1);
		const recovered = await expireAndRecover(retry.json().data.sessionId);
		expect(recovered.expired).toBe(1);
		expect(recovered.abortsQueued).toBe(boundary === 'after-db-commit' ? 1 : 0);
		expect(recovered.inventoryQueued).toBe(boundary === 'before-s3' ? 0 : 1);
		// Both recovery paths may discover the same target; the durable queue deduplicates it.
		expect((await lookup(payload.clientUploadId)).json().data.session.state).toBe('EXPIRED');
		if (boundary !== 'before-s3') expect(await db.multipartAbortTask.count({ where: { uploadId: [...uploads.keys()][0]! } })).toBe(1);
	});

	it('replays a bound draft submission before trying to reserve its item again', async () => {
		const created = await createProjectCrudRepository(db).createProjectWithAssets({
			exhibitionId, creatorId: actorId, title: 'Submission', slug: randomUUID(), status: 'DRAFT', members: [],
			manifest: [{ kind: 'GAME', slot: 'game', clientToken: 't'.repeat(32), required: true }],
		});
		const item = created.submission.items[0]!;
		const payload = { ...body(), submissionItem: { id: item.id, clientToken: item.clientToken } };
		const first = await post(created.id, payload);
		expect(first.statusCode, first.body).toBe(201);
		const retry = await post(created.id, payload);
		expect(retry.statusCode, retry.body).toBe(201);
		expect(retry.json().data).toEqual(first.json().data);
		expect(await db.assetUploadSession.findUnique({ where: { id: first.json().data.sessionId } })).toMatchObject({ submissionItemId: item.id });
		expect(storage.createMultipart).toHaveBeenCalledOnce();
	});

	async function makeActor(role: 'ADMIN' | 'OPERATOR' | 'USER') {
		const user = await db.user.create({ data: { googleSub: randomUUID(), email: `${randomUUID()}@example.test`, role } });
		const session = await db.authSession.create({ data: { userId: user.id, expiresAt: new Date(Date.now() + 3600000) } });
		return { user, headers: { cookie: `sid=${session.id}`, origin } };
	}
	async function posterAsset(projectId: number, label: string) {
		await db.storageBucket.upsert({ where: { bucket: 'public' }, update: {}, create: { bucket: 'public', visibility: 'PUBLIC' } });
		const asset = await db.asset.create({ data: { projectId, kind: 'POSTER', status: 'PROCESSING', originalName: `${label}.webp` } });
		const keys: Record<string, string> = {};
		for (const [role, key] of [['ORIGINAL', 'original'], ['CARD_480', 'card'], ['DISPLAY_960', 'display']] as const) {
			keys[role] = `public/images/${label}/${key}`;
			await db.assetRepresentation.create({ data: { asset: { connect: { id: asset.id } }, role, objectKey: keys[role], mimeType: 'image/webp', sizeBytes: 10n, state: 'READY', storageBucket: { connect: { bucket: 'public' } } } });
		}
		const ready = await db.asset.update({ where: { id: asset.id }, data: { status: 'READY' } });
		return { ...ready, keys };
	}
	async function draftWithPosterItem(ownerId: number, withItem: boolean) {
		const created = await createProjectCrudRepository(db).createProjectWithAssets({ exhibitionId, creatorId: ownerId, title: `Poster draft ${randomUUID()}`, slug: randomUUID(), status: 'DRAFT', visibility: 'STAFF', members: [], manifest: withItem ? [{ kind: 'POSTER', slot: 'poster', clientToken: 'p'.repeat(32), required: true }] : [] });
		expect(await db.projectSubmission.findUnique({ where: { projectId: created.id } })).toMatchObject({ state: 'PENDING' });
		return created;
	}

	it('accepts nullable expectedPosterAssetId when poster pointer is empty, then rejects stale empty expectation with 409 and no side effects', async () => {
		const student = await makeActor('USER');
		const p = await db.project.create({ data: { exhibitionId, creatorId: student.user.id, slug: randomUUID(), title: 'Student poster', status: 'PUBLISHED', visibility: 'PUBLIC' } });
		const real = await posterAsset(p.id, `real-${randomUUID()}`);
		await db.project.update({ where: { id: p.id }, data: { posterAssetId: real.id } });
		const otherAdmin = await makeActor('ADMIN');
		const legacy = await post(p.id, { ...body(), originalName: `pcu-temporary-1-${'d'.repeat(16)}-v2.png` }, app, 'poster', otherAdmin.headers);
		expect(legacy.statusCode, legacy.body).toBe(409);
		expect(legacy.json().error.code).toBe('POSTER_PRECONDITION_FAILED');
		const admin = await makeActor('ADMIN');
		const adminStale = await post(p.id, { ...body(), expectedPosterAssetId: null }, app, 'poster', admin.headers);
		expect(adminStale.statusCode, adminStale.body).toBe(409);
		expect(adminStale.json().error.code).toBe('POSTER_PRECONDITION_FAILED');
		expect(await db.project.findUnique({ where: { id: p.id } })).toMatchObject({ posterAssetId: real.id });
		expect(await db.asset.findUnique({ where: { id: real.id } })).toMatchObject({ status: 'READY' });
		expect(await db.assetRepresentation.count({ where: { assetId: real.id, state: 'READY' } })).toBe(3);
		expect(await db.orphanObject.count({ where: { storageKey: { in: Object.values(real.keys) } } })).toBe(0);
		expect(await db.assetUploadSession.count({ where: { projectId: p.id, kind: 'POSTER' } })).toBe(0);
	});

	it('accepts intentional replacement when expectedPosterAssetId observes current pointer', async () => {
		const student = await makeActor('USER');
		const p = await db.project.create({ data: { exhibitionId, creatorId: student.user.id, slug: randomUUID(), title: 'Student replacement', status: 'PUBLISHED', visibility: 'PUBLIC' } });
		const current = await posterAsset(p.id, `current-${randomUUID()}`);
		await db.asset.update({ where: { id: current.id }, data: { originalName: `pcu-temporary-1-${'e'.repeat(16)}-v2.png` } });
		await db.project.update({ where: { id: p.id }, data: { posterAssetId: current.id } });
		const res = await post(p.id, { ...body(), expectedPosterAssetId: current.id }, app, 'poster', student.headers);
		expect(res.statusCode, res.body).toBe(201);
		expect(await db.assetUploadSession.findUnique({ where: { id: res.json().data.sessionId } })).toMatchObject({ expectedTargetAssetId: current.id });
		expect(await db.asset.findUnique({ where: { id: current.id } })).toMatchObject({ status: 'READY' });
		expect(await db.project.findUnique({ where: { id: p.id } })).toMatchObject({ posterAssetId: current.id });
	});

	it('replays same clientUploadId after pointer changes without reserving again', async () => {
		const p = await project();
		const payload = { ...body(), expectedPosterAssetId: null };
		const first = await post(p.id, payload, app, 'poster');
		expect(first.statusCode, first.body).toBe(201);
		const real = await posterAsset(p.id, `changed-${randomUUID()}`);
		await db.project.update({ where: { id: p.id }, data: { posterAssetId: real.id } });
		const replay = await post(p.id, payload, await createApp(), 'poster');
		expect(replay.statusCode, replay.body).toBe(201);
		expect(replay.json().data).toEqual(first.json().data);
		expect(replay.json().data.sessionId).toBe(first.json().data.sessionId);
		expect(storage.createMultipart).toHaveBeenCalledOnce();
	});

	it.each([['ordinary-first', false], ['generated-first', true]])('single-active poster blocks %s second creation across distinct student and staff actors', async (_label, generatedFirst) => {
		const student = await makeActor('USER');
		const staff = await makeActor('ADMIN');
		const p = await db.project.create({ data: { exhibitionId, creatorId: student.user.id, slug: randomUUID(), title: 'Single active poster', status: 'DRAFT', visibility: 'STAFF' } });
		const generated = { ...body(), originalName: `pcu-temporary-1-${'a'.repeat(16)}-v2.png` };
		const ordinary = body();
		const first = await post(p.id, generatedFirst ? generated : ordinary, app, 'poster', generatedFirst ? staff.headers : student.headers);
		expect(first.statusCode, first.body).toBe(201);
		const second = await post(p.id, generatedFirst ? ordinary : generated, app, 'poster', generatedFirst ? student.headers : staff.headers);
		expect(second.statusCode, second.body).toBe(409);
		expect(second.json().error.code).toBe('POSTER_PRECONDITION_FAILED');
		expect(await db.assetUploadSession.count({ where: { projectId: p.id, kind: 'POSTER' } })).toBe(1);
	});

	it('allows generated filename at null pointer and ordinary filename with active ordinary session in opposite order', async () => {
		const student = await makeActor('USER');
		const p = await db.project.create({ data: { exhibitionId, creatorId: student.user.id, slug: randomUUID(), title: 'Generated at null', status: 'DRAFT', visibility: 'STAFF' } });
		const generated = await post(p.id, { ...body(), originalName: `pcu-temporary-1-${'b'.repeat(16)}-v2.png`, expectedPosterAssetId: null }, app, 'poster', student.headers);
		expect(generated.statusCode, generated.body).toBe(201);
		const q = await db.project.create({ data: { exhibitionId, creatorId: student.user.id, slug: randomUUID(), title: 'Ordinary active', status: 'DRAFT', visibility: 'STAFF' } });
		const ordinary = await post(q.id, body(), app, 'poster', student.headers);
		expect(ordinary.statusCode, ordinary.body).toBe(201);
		const blocked = await post(q.id, { ...body(), originalName: `pcu-temporary-1-${'c'.repeat(16)}-v2.png` }, app, 'poster', student.headers);
		expect(blocked.statusCode, blocked.body).toBe(409);
		expect(blocked.json().error.code).toBe('POSTER_PRECONDITION_FAILED');
	});

	it.each(['ADMIN', 'OPERATOR'] as const)('%s cannot submit on STAFF-visibility PENDING draft (empty manifest and EXPECTED item), but actual owner succeeds', async role => {
		const staff = await makeActor('USER');
		const privileged = await makeActor(role);
		for (const withItem of [false, true]) {
			const created = await draftWithPosterItem(staff.user.id, withItem);
			const item = created.submission.items[0];
			const payload = { ...body(), ...(item ? { submissionItem: { id: item.id, clientToken: item.clientToken } } : {}) };
			const before = await db.assetUploadSession.count({ where: { projectId: created.id } });
			const rejected = await post(created.id, payload, app, 'poster', privileged.headers);
			expect(rejected.statusCode, rejected.body).toBe(409);
			expect(rejected.json().error.code).toBe('POSTER_PRECONDITION_FAILED');
			expect(await db.asset.count({ where: { projectId: created.id } })).toBe(0);
			expect(await db.assetUploadSession.count({ where: { projectId: created.id } })).toBe(before);
			expect(await db.projectSubmissionItem.count({ where: { submissionId: created.submission.id } })).toBe(withItem ? 1 : 0);
			const detailDeps = {
				repository: createProjectCrudRepository(db),
				serializeProjectDetail: createProjectSerializer('http://localhost:3000').serializeProjectDetail,
				deletionBuckets: { publicBucket: 'public', protectedBucket: 'protected' },
				abortMultipart: async () => {}, wakeDeletionWorker() {}, wakeMaintenance() {}, logger: app.log,
			};
			expect((await getProjectDetail(detailDeps, created.id, privileged.user.id, role)).canUploadPoster).toBe(false);
			expect((await getProjectDetail(detailDeps, created.id, staff.user.id, 'USER')).canUploadPoster).toBe(true);
			const ok = await post(created.id, payload, app, 'poster', staff.headers);
			expect(ok.statusCode, ok.body).toBe(201);
		}
	});
});
