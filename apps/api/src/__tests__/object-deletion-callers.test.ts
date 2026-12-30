import { describe, expect, it, vi } from 'vitest';
import { deleteAsset } from '../modules/assets/service.js';

function assetDeletionHarness() {
	const repository = {
		findAllBannedIps: vi.fn(),
		findAssetByIdForDownload: vi.fn(),
		findAssetsByLegacyStorageKey: vi.fn(),
		recordMigrationObservations: vi.fn(),
		upsertBannedIp: vi.fn(),
		findAssetByIdWithProject: vi.fn().mockResolvedValue({
			id: 41,
			projectId: 7,
			project: { posterAssetId: 41 },
		}),
		commitAssetDeletion: vi.fn().mockResolvedValue({ id: 41, projectId: 7 }),
	};
	const wakeDeletionWorker = vi.fn();
	const deps = {
		protectedBucket: 'protected',
		presign: vi.fn(),
		bucketForKind: () => 'protected',
		wakeDeletionWorker,
		loadProjectWithAccess: vi.fn().mockResolvedValue(undefined),
		downloadLimiter: {
			add: vi.fn(),
			loadBannedIps: vi.fn(),
			check: vi.fn().mockReturnValue('ok' as const),
		},
		logger: { info: vi.fn(), warn: vi.fn(), error: vi.fn() },
		repository,
	};
	return { deps, repository, wakeDeletionWorker };
}

describe('durable object deletion callers', () => {
	const actor = { id: 1, role: 'ADMIN' } as const;

	it('wakes the worker once, after the deletion and outbox have committed', async () => {
		const { deps, repository, wakeDeletionWorker } = assetDeletionHarness();
		let complete!: () => void;
		repository.commitAssetDeletion.mockImplementationOnce(() => new Promise((resolve) => {
			complete = () => resolve({ id: 41, projectId: 7 });
		}));
		const result = deleteAsset(deps, 41, actor);
		await vi.waitFor(() => expect(repository.commitAssetDeletion).toHaveBeenCalledWith(41, 7, actor));
		expect(wakeDeletionWorker).not.toHaveBeenCalled();
		complete();
		await expect(result).resolves.toEqual({ projectId: 7 });
		expect(wakeDeletionWorker).toHaveBeenCalledOnce();
	});

	it('does not wake the worker when the transaction cannot commit', async () => {
		const { deps, repository, wakeDeletionWorker } = assetDeletionHarness();
		repository.commitAssetDeletion.mockRejectedValueOnce(new Error('database unavailable'));
		await expect(deleteAsset(deps, 41, actor)).rejects.toThrow('database unavailable');
		expect(wakeDeletionWorker).not.toHaveBeenCalled();
	});

	it('does not accept an asset that moved after the initial lookup', async () => {
		const { deps, repository, wakeDeletionWorker } = assetDeletionHarness();
		repository.commitAssetDeletion.mockResolvedValueOnce(null);
		await expect(deleteAsset(deps, 41, actor)).rejects.toMatchObject({ statusCode: 404 });
		expect(wakeDeletionWorker).not.toHaveBeenCalled();
	});

	it('never starts a deletion if project access was denied', async () => {
		const { deps, repository, wakeDeletionWorker } = assetDeletionHarness();
		deps.loadProjectWithAccess.mockRejectedValueOnce(new Error('not allowed'));
		await expect(deleteAsset(deps, 41, actor)).rejects.toThrow('not allowed');
		expect(repository.commitAssetDeletion).not.toHaveBeenCalled();
		expect(wakeDeletionWorker).not.toHaveBeenCalled();
	});
});
