import { resolveRoleUploadLimits } from '../shared/upload-policy.js';
import { createHash } from 'node:crypto';
import { describe, expect, it, vi } from 'vitest';
import {
	decodePersistedSourceIdentityManifest,
	SOURCE_IDENTITY_BLOCK_SIZE_BYTES,
	sourceIdentityRoot,
} from '../modules/admin/game-upload/source-identity.js';
import { createAssetUploadService } from '../modules/asset-upload/service.js';
import type { AssetUploadRepository, AssetUploadSessionRecord } from '../modules/asset-upload/ports.js';
import { DirectAssetUploadCreateRequestSchema, DIRECT_UPLOAD_PART_CAPABILITY_BATCH_MAX } from '@pcu/contracts';
import { reservePartCapabilityCount } from '../modules/asset-upload/repository.js';

function sourceProof(bytes: Buffer) {
	const digests = [createHash('sha256').update(bytes).digest('hex')];
	return {
		sourceIdentityAlgorithm: 'SHA256_BLOCK_MANIFEST_V1' as const,
		sourceIdentity: sourceIdentityRoot(bytes.length, SOURCE_IDENTITY_BLOCK_SIZE_BYTES, digests),
		sourceIdentityBlockSizeBytes: SOURCE_IDENTITY_BLOCK_SIZE_BYTES,
		sourceIdentityBlockDigests: digests,
	};
}

function sourceProofForSize(sizeBytes: number) {
	const digests = Array.from(
		{ length: Math.ceil(sizeBytes / SOURCE_IDENTITY_BLOCK_SIZE_BYTES) },
		() => '00'.repeat(32),
	);
	return {
		sourceIdentityAlgorithm: 'SHA256_BLOCK_MANIFEST_V1' as const,
		sourceIdentity: sourceIdentityRoot(sizeBytes, SOURCE_IDENTITY_BLOCK_SIZE_BYTES, digests),
		sourceIdentityBlockSizeBytes: SOURCE_IDENTITY_BLOCK_SIZE_BYTES,
		sourceIdentityBlockDigests: digests,
	};
}

function session(overrides: Partial<AssetUploadSessionRecord> = {}): AssetUploadSessionRecord {
	return {
		id: 'direct-game-1', projectId: 7, exhibitionId: null, userId: 11, kind: 'GAME', state: 'UPLOADING', originalName: 'game.zip', declaredMimeType: 'application/zip',
		totalBytes: 7n, partSizeBytes: 5, totalParts: 2, bucket: 'protected', objectKey: 'protected/uploads/direct-game-1/1/source.zip', uploadId: 'garage-upload-1', generation: 1,
		sourceIdentityAlgorithm: 'SHA256_BLOCK_MANIFEST_V1', sourceIdentity: 'a'.repeat(64), sourceIdentityBlockSizeBytes: SOURCE_IDENTITY_BLOCK_SIZE_BYTES, sourceIdentityBlockManifest: '',
		completionLeaseToken: null, completionLeaseUntil: null, completionResult: null, validationLeaseToken: null, validationLeaseUntil: null,
		expectedTargetAssetId: null, expectedTargetAssetUpdatedAt: null, resultAssetId: null, resultRepresentationId: null,
		expiresAt: new Date('2026-09-01T00:00:00.000Z'), ...overrides,
	};
}

function harness(current = session(), configOverrides: Partial<{
	partSizeBytes: number;
	partUrlRefreshMax: number;
	maxBytesFor(actor: { id: number; role: string }, kind: string): number | Promise<number>;
}> = {}) {
	const wakeMaintenance = vi.fn();
	const repository = {
		createAllocating: vi.fn(async (value) => session({ ...value, state: 'ALLOCATING', uploadId: null })),
		expireStaleAllocations: vi.fn(async () => 0),
		failAllocation: vi.fn(async () => true),
		setAllocated: vi.fn(async () => true), findById: vi.fn(async () => current),
		cancel: vi.fn(async () => ({ cancelled: true })),
		reservePartCapabilities: vi.fn(async () => current), claimCompletion: vi.fn(async () => 'claimed' as const), renewCompletion: vi.fn(async () => true),
		markVerifying: vi.fn(async () => true), revertUploading: vi.fn(async () => true), queueAbort: vi.fn(async () => undefined),
		claimVerifying: vi.fn(async () => []), renewValidation: vi.fn(async () => true), commitGameReady: vi.fn(), markRejected: vi.fn(),
	} as unknown as AssetUploadRepository;
	const storage = {
		createMultipart: vi.fn(async () => 'garage-upload-1'),
		listParts: vi.fn(async () => [{ partNumber: 1, etag: '"one"', sizeBytes: 5 }, { partNumber: 2, etag: 'two', sizeBytes: 2 }]),
		completeMultipart: vi.fn(async () => undefined),
		head: vi.fn(async () => ({ size: 7, etag: ' W/"garage-opaque-2" ' })),
		abortMultipart: vi.fn(),
	};
	const service = createAssetUploadService({
		repository, storage, partSigner: { presignUploadPart: vi.fn(async (_b, _k, _u, part) => `https://garage.test/part/${part}`) },
		clock: { now: () => new Date('2026-08-21T00:00:00.000Z') }, ids: { next: () => 'direct-game-1' },
		config: {
			bucket: 'protected', sessionTtlMs: 60_000, partSizeBytes: 5,
			partUrlTtlSeconds: 60, partUrlRefreshMax: 20, maxBytesFor: () => 100,
			...configOverrides,
		},
		authorizeProjectWrite: vi.fn(async () => ({ exhibitionId: 1, status: 'PUBLISHED' })),
		authorizeExhibitionWrite: vi.fn(async () => undefined),
		wakeMaintenance,
	});
	return { service, repository, storage, wakeMaintenance };
}

describe('canonical direct GAME control plane', () => {
	it('persists ALLOCATING before Garage allocation and never exposes an API UploadPart body path', async () => {
		const { service, repository, storage } = harness();
		const bytes = Buffer.from('fixture');
		await expect(service.createSession({ id: 11, role: 'USER' }, { owner: { type: 'PROJECT', id: 7 }, kind: 'GAME', clientUploadId: crypto.randomUUID(), originalName: 'game.zip', totalBytes: bytes.length, ...sourceProof(bytes) })).resolves.toMatchObject({ generation: 1, totalParts: 2 });
		expect(repository.createAllocating).toHaveBeenCalledBefore(storage.createMultipart as never);
		expect(repository.expireStaleAllocations).toHaveBeenCalledWith({ type: 'PROJECT', id: 7 });
		expect(storage).not.toHaveProperty('uploadPart');
		const allocating = (repository.createAllocating as ReturnType<typeof vi.fn>).mock.calls[0]![0];
		expect(decodePersistedSourceIdentityManifest(allocating.sourceIdentityBlockManifest))
			.toEqual(Buffer.from(sourceProof(bytes).sourceIdentityBlockDigests[0]!, 'hex'));
	});

	it('closes an ALLOCATING slot after an ambiguous CreateMultipart failure so retry is immediately available', async () => {
		const { service, repository, storage } = harness();
		const bytes = Buffer.from('fixture');
		storage.createMultipart.mockRejectedValueOnce(new Error('Garage connection reset'));

		await expect(service.createSession({ id: 11, role: 'USER' }, { owner: { type: 'PROJECT', id: 7 }, kind: 'GAME', clientUploadId: crypto.randomUUID(),
			originalName: 'game.zip', totalBytes: bytes.length, ...sourceProof(bytes),
		})).rejects.toMatchObject({ statusCode: 503 });
		expect(repository.failAllocation).toHaveBeenCalledWith(expect.objectContaining({
			sessionId: 'direct-game-1', generation: 1, reason: expect.stringContaining('Garage connection reset'),
		}));

		await expect(service.createSession({ id: 11, role: 'USER' }, { owner: { type: 'PROJECT', id: 7 }, kind: 'GAME', clientUploadId: crypto.randomUUID(),
			originalName: 'game.zip', totalBytes: bytes.length, ...sourceProof(bytes),
		})).resolves.toMatchObject({ sessionId: 'direct-game-1' });
		expect(repository.createAllocating).toHaveBeenCalledTimes(2);
	});

	it('accepts only the canonical base64 source-manifest representation for direct workers', () => {
		expect(() => decodePersistedSourceIdentityManifest({ digests: ['a'.repeat(64)] }))
			.toThrow('Persisted source identity manifest is malformed');
		expect(() => decodePersistedSourceIdentityManifest(['a'.repeat(64)]))
			.toThrow('Persisted source identity manifest is malformed');
	});

	it('creates IMAGE/POSTER sessions with exactly one authorized domain owner', async () => {
		const { service, repository } = harness();
		const bytes = Buffer.from('fixture');
		await expect(service.createSession({ id: 11, role: 'USER' }, { owner: { type: 'PROJECT', id: 7 }, kind: 'IMAGE', clientUploadId: crypto.randomUUID(),
			originalName: 'photo.png', totalBytes: bytes.length, declaredMimeType: 'image/png', ...sourceProof(bytes),
		})).resolves.toMatchObject({ owner: { type: 'PROJECT', id: 7 } });
		expect(repository.createAllocating).toHaveBeenLastCalledWith(expect.objectContaining({ kind: 'IMAGE', projectId: 7, exhibitionId: null }));
		await expect(service.createSession({ id: 11, role: 'ADMIN' }, { owner: { type: 'EXHIBITION', id: 9 }, kind: 'POSTER', clientUploadId: crypto.randomUUID(),
			originalName: 'poster.pdf', totalBytes: bytes.length, declaredMimeType: 'application/pdf', ...sourceProof(bytes),
		})).resolves.toMatchObject({ owner: { type: 'EXHIBITION', id: 9 } });
		expect(repository.createAllocating).toHaveBeenLastCalledWith(expect.objectContaining({ kind: 'POSTER', projectId: null, exhibitionId: 9 }));
	});

	it('requires an explicit owner, kind and recovery ID in the shared JSON contract', () => {
		const request = {
			owner: { type: 'PROJECT', id: 7 }, kind: 'DOCUMENT', clientUploadId: crypto.randomUUID(),
			originalName: 'notes.txt', totalBytes: 1, ...sourceProof(Buffer.from('x')),
		};
		expect(DirectAssetUploadCreateRequestSchema.parse(request)).toEqual(request);
		for (const change of [
			{ clientUploadId: undefined }, { kind: 'UNKNOWN' }, { owner: { type: 'PROJECT', id: 0 } },
			{ owner: { type: 'EXHIBITION', id: 2, projectId: 3 } }, { uploadKind: 'GAME' },
		]) expect(DirectAssetUploadCreateRequestSchema.safeParse({ ...request, ...change }).success).toBe(false);
	});

	it('rejects incompatible owner, MIME, voting and submission combinations before allocation', async () => {
		const { service, repository, storage } = harness();
		const actor = { id: 11, role: 'ADMIN' };
		const request = {
			owner: { type: 'EXHIBITION' as const, id: 9 }, clientUploadId: crypto.randomUUID(),
			originalName: 'poster.png', totalBytes: 1, ...sourceProof(Buffer.from('x')),
		};
		for (const change of [
			{ kind: 'GAME' }, { kind: 'IMAGE', declaredMimeType: 'image/gif' },
			{ kind: 'IMAGE', declaredMimeType: 'image/png', voteId: crypto.randomUUID() },
			{ kind: 'POSTER', submissionItem: { id: crypto.randomUUID(), clientToken: 'a'.repeat(32) } },
		] as const) {
			await expect(service.createSession(actor, { ...request, ...change })).rejects.toMatchObject({ statusCode: 400 });
		}
		expect(repository.createAllocating).not.toHaveBeenCalled();
		expect(storage.createMultipart).not.toHaveBeenCalled();
	});

	it('uses Garage ListParts as the completion authority and transitions only to VERIFYING', async () => {
		const { service, storage, repository } = harness();
		await expect(service.complete({ id: 11, role: 'USER' }, 'direct-game-1', { generation: 1, parts: [{ partNumber: 2, etag: 'two', sizeBytes: 2 }, { partNumber: 1, etag: 'one', sizeBytes: 5 }] })).resolves.toMatchObject({ status: 'VERIFYING' });
		expect(storage.completeMultipart).toHaveBeenCalledWith('protected', expect.any(String), 'garage-upload-1', [{ partNumber: 1, etag: '"one"', sizeBytes: 5 }, { partNumber: 2, etag: 'two', sizeBytes: 2 }]);
		expect(repository.markVerifying).toHaveBeenCalledWith(expect.objectContaining({
			completedSize: 7,
			result: {
				status: 'VERIFYING', sessionId: 'direct-game-1', generation: 1, sizeBytes: 7,
				etag: 'W/"garage-opaque-2"',
			},
		}));
		expect((repository.markVerifying as ReturnType<typeof vi.fn>).mock.calls[0]![0].result)
			.not.toHaveProperty('checksum');
	});

	it('persists multipart ETag provenance when HEAD recovers an ambiguous CompleteMultipart failure', async () => {
		const { service, storage, repository } = harness();
		storage.completeMultipart.mockRejectedValueOnce(new Error('Garage connection reset'));
		storage.head.mockResolvedValueOnce({ size: 7, etag: '"deadbeef-2"' });

		await expect(service.complete(
			{ id: 11, role: 'USER' },
			'direct-game-1',
			{ generation: 1, parts: [
				{ partNumber: 1, etag: 'one', sizeBytes: 5 },
				{ partNumber: 2, etag: 'two', sizeBytes: 2 },
			] },
		)).resolves.toMatchObject({ status: 'VERIFYING' });
		expect(repository.markVerifying).toHaveBeenCalledWith(expect.objectContaining({
			result: expect.objectContaining({ etag: '"deadbeef-2"' }),
		}));
		expect(repository.revertUploading).not.toHaveBeenCalled();
	});

	it.each(['VERIFYING', 'READY', 'REJECTED', 'CANCELLED', 'EXPIRED'] as const)(
		'resolves ambiguous completion consistently with a repeated completion after the session reaches %s',
		async state => {
			const current = session();
			const { service, storage, repository } = harness(current);
			storage.completeMultipart.mockRejectedValueOnce(new Error('Garage connection reset'));
			storage.head.mockResolvedValueOnce({ size: 7, etag: '"complete"' });
			vi.mocked(repository.markVerifying).mockResolvedValueOnce(false);
			vi.mocked(repository.findById).mockResolvedValueOnce(current).mockResolvedValueOnce(session({ state }));

			const completion = service.complete({ id: 11, role: 'USER' }, 'direct-game-1', {
				generation: 1,
				parts: [{ partNumber: 1, etag: 'one', sizeBytes: 5 }, { partNumber: 2, etag: 'two', sizeBytes: 2 }],
			});
			if (state === 'VERIFYING' || state === 'READY') {
				await expect(completion).resolves.toMatchObject({ status: state, generation: 1, sizeBytes: 7 });
			} else {
				await expect(completion).rejects.toMatchObject({ statusCode: 409 });
			}
			expect(repository.markVerifying).toHaveBeenCalledOnce();
		},
	);

	it('reverts only its own unexpired completion lease when no completed object exists', async () => {
		const { service, storage, repository } = harness();
		storage.completeMultipart.mockRejectedValueOnce(new Error('Garage connection reset'));
		(storage.head as unknown as ReturnType<typeof vi.fn>).mockResolvedValueOnce(null);

		await expect(service.complete({ id: 11, role: 'USER' }, 'direct-game-1', {
			generation: 1,
			parts: [{ partNumber: 1, etag: 'one', sizeBytes: 5 }, { partNumber: 2, etag: 'two', sizeBytes: 2 }],
		})).rejects.toThrow('Garage connection reset');
		expect(repository.revertUploading).toHaveBeenCalledWith(
			'direct-game-1', 1, 'direct-game-1', expect.stringContaining('Garage connection reset'),
		);
	});

	it('rejects a client manifest that disagrees with Garage', async () => {
		const { service, storage } = harness();
		await expect(service.complete({ id: 11, role: 'USER' }, 'direct-game-1', { generation: 1, parts: [{ partNumber: 1, etag: 'forged', sizeBytes: 5 }, { partNumber: 2, etag: 'two', sizeBytes: 2 }] })).rejects.toMatchObject({ statusCode: 409 });
		expect(storage.completeMultipart).not.toHaveBeenCalled();
	});

	it('allocates WEBGL through the same byte-free multipart control path', async () => {
		const { service, repository, storage } = harness();
		const bytes = Buffer.from('webgl-fixture');
		await expect(service.createSession({ id: 11, role: 'USER' }, { owner: { type: 'PROJECT', id: 7 }, kind: 'WEBGL', clientUploadId: crypto.randomUUID(),
			originalName: 'webgl.zip', totalBytes: bytes.length, ...sourceProof(bytes),
		})).resolves.toMatchObject({ generation: 1, totalParts: 3 });
		expect(repository.createAllocating).toHaveBeenCalledWith(expect.objectContaining({ kind: 'WEBGL' }));
		expect(storage.createMultipart).toHaveBeenCalledWith('protected', expect.stringContaining('/source.zip'), 'application/zip');
	});

	it('accepts the exact 5 GiB boundary as 320 parts and rejects max + 1 without allocating storage', async () => {
		const maximum = 5 * 1024 * 1024 * 1024;
		const { service, repository, storage } = harness(session(), {
			partSizeBytes: 16 * 1024 * 1024,
			maxBytesFor: () => maximum,
		});
		await expect(service.createSession({ id: 11, role: 'USER' }, { owner: { type: 'PROJECT', id: 7 }, kind: 'GAME', clientUploadId: crypto.randomUUID(),
			originalName: 'maximum.zip', totalBytes: maximum, ...sourceProofForSize(maximum),
		})).resolves.toMatchObject({ totalParts: 320, partSizeBytes: 16 * 1024 * 1024 });
		await expect(service.createSession({ id: 11, role: 'USER' }, { owner: { type: 'PROJECT', id: 7 }, kind: 'GAME', clientUploadId: crypto.randomUUID(),
			originalName: 'too-large.zip', totalBytes: maximum + 1, ...sourceProofForSize(maximum + 1),
		})).rejects.toMatchObject({ statusCode: 400 });
		expect(repository.createAllocating).toHaveBeenCalledTimes(1);
		expect(storage.createMultipart).toHaveBeenCalledTimes(1);
	});

	it('issues bounded batches and fences every URL batch by generation', async () => {
		const current = session({ totalParts: 320, totalBytes: BigInt(5 * 1024 * 1024 * 1024) });
		const { service, repository } = harness(current, { partUrlRefreshMax: 64 });
		const checksumSha256 = Buffer.alloc(32).toString('base64');
		const batch = Array.from({ length: DIRECT_UPLOAD_PART_CAPABILITY_BATCH_MAX }, (_, index) => ({
			partNumber: index + 1, checksumSha256,
		}));
		await expect(service.signParts({ id: 11, role: 'USER' }, current.id, {
			generation: 1, parts: batch,
		})).resolves.toMatchObject({ generation: 1, parts: expect.arrayContaining([
			expect.objectContaining({ partNumber: 1 }), expect.objectContaining({ partNumber: 32 }),
		]) });
		expect(repository.reservePartCapabilities).toHaveBeenCalledWith({
			sessionId: current.id, actorId: 11, generation: 1,
			partCount: DIRECT_UPLOAD_PART_CAPABILITY_BATCH_MAX, maxRefreshIssues: 64,
		});

		await expect(service.signParts({ id: 11, role: 'USER' }, current.id, {
			generation: 1,
			parts: [...batch, { partNumber: 33, checksumSha256 }],
		})).rejects.toMatchObject({ statusCode: 400 });
		await expect(service.signParts({ id: 11, role: 'USER' }, current.id, {
			generation: 2, parts: [batch[0]!],
		})).rejects.toMatchObject({ statusCode: 409 });
	});

	it('persists a session-lifetime totalParts plus bounded-refresh capability budget across batches', () => {
		let issued = 0;
		for (let batch = 0; batch < 10; batch += 1) {
			issued = reservePartCapabilityCount({ totalParts: 320, issued, requested: 32, maxRefreshIssues: 64 });
		}
		expect(issued).toBe(320);
		issued = reservePartCapabilityCount({ totalParts: 320, issued, requested: 64, maxRefreshIssues: 64 });
		expect(issued).toBe(384);
		expect(() => reservePartCapabilityCount({
			totalParts: 320, issued, requested: 1, maxRefreshIssues: 64,
		})).toThrow('DIRECT_UPLOAD_CAPABILITY_QUOTA');
	});

	it('does not turn repeated replacement requests into a rolling-window allowance', () => {
		let issued = 0;
		// A client may request the same part repeatedly after a URL expires. Each
		// replacement consumes the one persisted session-lifetime budget.
		for (let request = 0; request < 3; request += 1) {
			issued = reservePartCapabilityCount({ totalParts: 2, issued, requested: 1, maxRefreshIssues: 2 });
		}
		expect(issued).toBe(3);
		issued = reservePartCapabilityCount({ totalParts: 2, issued, requested: 1, maxRefreshIssues: 2 });
		expect(issued).toBe(4);
		expect(() => reservePartCapabilityCount({ totalParts: 2, issued, requested: 1, maxRefreshIssues: 2 }))
			.toThrow('DIRECT_UPLOAD_CAPABILITY_QUOTA');
	});

	it('allocates VIDEO as opaque bytes and leaves MIME verification to the worker', async () => {
		const { service, repository, storage } = harness();
		const bytes = Buffer.from('video-fixture');
		await expect(service.createSession({ id: 11, role: 'USER' }, { owner: { type: 'PROJECT', id: 7 }, kind: 'VIDEO', clientUploadId: crypto.randomUUID(),
			originalName: 'demo.mp4', totalBytes: bytes.length, ...sourceProof(bytes),
		})).resolves.toMatchObject({ generation: 1, totalParts: 3 });
		expect(repository.createAllocating).toHaveBeenCalledWith(expect.objectContaining({
			kind: 'VIDEO', declaredMimeType: '', objectKey: expect.stringMatching(/source\.bin$/),
		}));
		expect(storage.createMultipart).toHaveBeenCalledWith('protected', expect.stringMatching(/source\.bin$/), 'application/octet-stream');
	});

	it('treats durable CANCELLED as an idempotent cancel and wakes maintenance after success', async () => {
		const current = session({ state: 'CANCELLED', uploadId: null });
		const { service, repository, wakeMaintenance } = harness(current);
		(repository.cancel as unknown as ReturnType<typeof vi.fn>).mockResolvedValue({ cancelled: true });

		await expect(service.cancel({ id: 11, role: 'USER' }, current.id)).resolves.toBeUndefined();
		expect(repository.cancel).toHaveBeenCalledWith(current.id, current.userId);
		expect(wakeMaintenance).toHaveBeenCalledOnce();
		expect(repository.cancel).toHaveBeenCalledBefore(wakeMaintenance);
	});

	it.each(['COMPLETING', 'VERIFYING', 'READY'] as const)(
		'preserves the cancel conflict for %s sessions and does not wake maintenance',
		async (state) => {
			const current = session({ state });
			const { service, repository, wakeMaintenance } = harness(current);
			(repository.cancel as unknown as ReturnType<typeof vi.fn>).mockResolvedValue({ cancelled: false });

			await expect(service.cancel({ id: 11, role: 'USER' }, current.id))
				.rejects.toMatchObject({ statusCode: 409 });
			expect(wakeMaintenance).not.toHaveBeenCalled();
		},
	);
});

it.each(['GAME', 'WEBGL'] as const)('%s awaits current administrator settings and preserves role ceilings', async kind => {
	let maxGameFileMb = 1;
	const policy = { UPLOAD_USER_GAME_MAX_MB: 2, UPLOAD_PRIVILEGED_GAME_MAX_MB: 4,
		UPLOAD_USER_IMAGE_MAX_MB: 1, UPLOAD_PRIVILEGED_IMAGE_MAX_MB: 1,
		UPLOAD_USER_REQUEST_MAX_MB: 2, UPLOAD_PRIVILEGED_REQUEST_MAX_MB: 4,
		UPLOAD_USER_MAX_FILES: 10, UPLOAD_PRIVILEGED_MAX_FILES: 10 };
	const { service, storage } = harness(session(), {
		partSizeBytes: 1024 * 1024,
		maxBytesFor: async actor => { await Promise.resolve(); return resolveRoleUploadLimits(policy, actor.role, { maxGameFileMb }).gameMaxBytes; },
	});
	const create = (role: string, bytes: number) => service.createSession(
		{ id: 11, role }, { owner: { type: 'PROJECT', id: 7 }, kind, clientUploadId: crypto.randomUUID(), originalName: 'game.zip', totalBytes: bytes, ...sourceProofForSize(bytes) });
	await expect(create('USER', 1024 ** 2)).resolves.toBeDefined();
	await expect(create('ADMIN', 1024 ** 2 + 1)).rejects.toMatchObject({ statusCode: 400 });
	maxGameFileMb = 3;
	await expect(create('USER', 2 * 1024 ** 2)).resolves.toBeDefined();
	await expect(create('USER', 2 * 1024 ** 2 + 1)).rejects.toMatchObject({ statusCode: 400 });
	await expect(create('OPERATOR', 3 * 1024 ** 2)).resolves.toBeDefined();
	maxGameFileMb = 10;
	await expect(create('ADMIN', 4 * 1024 ** 2 + 1)).rejects.toMatchObject({ statusCode: 400 });
	expect(storage.createMultipart).toHaveBeenCalledTimes(3);
});
