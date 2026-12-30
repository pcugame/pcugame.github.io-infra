import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import type { PrismaClient } from '../generated/prisma/client.js';
import { createAssetsRepository } from '../modules/assets/repository.js';
import { createObjectReferenceResolver } from '../modules/orphan/reference-resolver.js';
import { createOrphanRepository } from '../modules/orphan/repository.js';
import { runOrphanReaper } from '../modules/orphan/service.js';
import { createIsolatedMigratedDatabase } from './helpers/isolated-migrated-database.js';

describe.runIf(process.env['RUN_POSTGRES_INTEGRATION'] === 'true')('atomic asset deletion', () => {
	let database: Awaited<ReturnType<typeof createIsolatedMigratedDatabase>>;
	let db: PrismaClient;
	let actor: { id: number; role: 'USER' };
	let exhibitionId: number;
	const bucket = 'protected';
	beforeAll(async () => {
		database = await createIsolatedMigratedDatabase(process.env['DATABASE_URL']!);
		db = database.createClient();
		const user = await db.user.create({ data: { googleSub: randomUUID(), email: randomUUID() + '@test.invalid' } });
		actor = { id: user.id, role: 'USER' };
		exhibitionId = (await db.exhibition.create({
			data: { title: 'Deletion', year: 2094, isModificationEnabled: true },
		})).id;
		await db.storageBucket.createMany({ data: [
			{ bucket, visibility: 'PROTECTED' }, { bucket: 'public', visibility: 'PUBLIC' },
		] });
	});
	afterAll(async () => { await database?.close(); });

	async function fixture(key: string) {
		const project = await db.project.create({ data: {
			exhibitionId, creatorId: actor.id, slug: randomUUID(), title: 'Deletion fixture', status: 'DRAFT',
		} });
		const asset = await db.asset.create({ data: {
			projectId: project.id, kind: 'GAME', status: 'READY', originalName: 'game.zip',
			representations: { create: {
				role: 'ORIGINAL', bucket, objectKey: key, state: 'READY', mimeType: 'application/zip', sizeBytes: 10n,
			} },
		} });
		const remove = () => createAssetsRepository(db).commitAssetDeletion(asset.id, project.id, actor);
		const state = async () => ({
			status: (await db.asset.findUniqueOrThrow({ where: { id: asset.id } })).status,
			version: (await db.project.findUniqueOrThrow({ where: { id: project.id } })).version,
			targets: await db.orphanObject.count({ where: { bucket, storageKey: key } }),
		});
		return { remove, state, project, asset };
	}

	it('rolls back the status and project version when recording cleanup fails', async () => {
		const f = await fixture('rollback.zip');
		const before = await f.state();
		await db.$executeRawUnsafe(`CREATE FUNCTION fail_asset_cleanup() RETURNS trigger LANGUAGE plpgsql AS $$
			BEGIN RAISE EXCEPTION 'injected outbox failure' USING ERRCODE='23514'; END $$`);
		await db.$executeRawUnsafe(`CREATE TRIGGER fail_asset_cleanup BEFORE INSERT ON orphan_objects
			FOR EACH ROW WHEN (NEW.storage_key = 'rollback.zip') EXECUTE FUNCTION fail_asset_cleanup()`);
		await expect(f.remove()).rejects.toThrow('injected outbox failure');
		expect(await f.state()).toEqual(before);
	});

	it('serializes concurrent deletes and resumes old DELETING rows without double counting', async () => {
		const f = await fixture('duplicate.zip');
		await Promise.all([f.remove(), f.remove()]);
		expect(await f.state()).toEqual({ status: 'DELETED', version: f.project.version + 1, targets: 1 });
		const prior = await fixture('interrupted.zip');
		await db.asset.update({ where: { id: prior.asset.id }, data: { status: 'DELETING' } });
		await prior.remove();
		expect(await prior.state()).toEqual({ status: 'DELETED', version: prior.project.version, targets: 1 });
	});

	it.each(['UPLOADING', 'AWAITING_REVIEW'] as const)('protects a new %s reference from an old retry', async (state) => {
		const key = 'protected/uploads/' + randomUUID() + '/source.zip';
		const f = await fixture(key);
		await f.remove();
		const sourceIdentity = 'a'.repeat(64);
		const session = await db.assetUploadSession.create({ data: {
			id: randomUUID(), projectId: f.project.id, userId: actor.id, kind: 'GAME', state,
			originalName: 'game.zip', totalBytes: 10n, partSizeBytes: 10, totalParts: 1,
			bucket, objectKey: key, generation: 2, sourceIdentityAlgorithm: 'SHA256_BLOCK_MANIFEST_V1',
			sourceIdentity, sourceIdentityBlockSizeBytes: 1048576, sourceIdentityBlockManifest: {},
			expiresAt: new Date(Date.now() + 60000),
		} });
		if (state === 'AWAITING_REVIEW') {
			await db.buildReview.create({ data: {
				sessionId: session.id, generation: session.generation, sourceIdentity,
				validatorVersion: 'fixture', inspection: {},
			} });
		}
		await f.remove();
		const logger = { info: vi.fn(), error: vi.fn() };
		const storage = { delete: vi.fn(), deleteKeys: vi.fn(), listKeyPage: vi.fn() };
		await runOrphanReaper({
			repository: createOrphanRepository(db), logger, storage, clock: { now: () => new Date() },
			references: createObjectReferenceResolver(db, { publicBucket: 'public', protectedBucket: bucket }, logger),
		});
		expect(storage.delete.mock.calls.some(([b, k]) => b === bucket && k === key)).toBe(false);
		expect(storage.deleteKeys).not.toHaveBeenCalled();
		expect(await db.orphanObject.findFirst({ where: { bucket, storageKey: key } })).toMatchObject({ state: 'CANCELLED' });
		expect(await db.assetUploadSession.findUnique({ where: { id: session.id } })).toMatchObject({ state, generation: 2 });
	});
});
