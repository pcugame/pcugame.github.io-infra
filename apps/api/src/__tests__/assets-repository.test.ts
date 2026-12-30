import { describe, expect, it, vi } from 'vitest';
import type { PrismaClient } from '../generated/prisma/client.js';
import { createAssetsRepository } from '../modules/assets/repository.js';

function fixture(status: 'READY' | 'DELETING' | 'DELETED' = 'READY') {
	const tx = {
		project: {
			findUniqueOrThrow: vi.fn(async () => ({
				id: 7, creatorId: 1, exhibitionId: 3, publicationStatus: 'PRIVATE',
			})),
			update: vi.fn(),
			updateMany: vi.fn(),
		},
		exhibition: { findUniqueOrThrow: vi.fn(async () => ({ isModificationEnabled: true })) },
		projectSubmission: { findUnique: vi.fn(async () => null) },
		asset: { update: vi.fn() },
		orphanObject: { upsert: vi.fn() },
		$queryRaw: vi.fn()
			.mockResolvedValueOnce([{ id: 7 }])
			.mockResolvedValueOnce([{ id: 3 }])
			.mockResolvedValueOnce([{ id: 42, kind: 'POSTER', status }])
			.mockResolvedValueOnce([
				{ role: 'ORIGINAL', bucket: 'private', objectKey: 'poster.jpg' },
				{ role: 'CARD_480', bucket: 'public', objectKey: 'card.webp' },
			]),
	};
	const transaction = vi.fn(async (operation) => operation(tx));
	const repository = createAssetsRepository({ $transaction: transaction } as unknown as PrismaClient);
	const run = () => repository.commitAssetDeletion(42, 7, { id: 1, role: 'ADMIN' });
	return { run, tx, transaction };
}

describe('assets repository', () => {
	it('commits a poster change, one version increment and both exact object keys together', async () => {
		const { run, tx, transaction } = fixture();
		await expect(run()).resolves.toEqual({ id: 42, projectId: 7 });
		expect(transaction).toHaveBeenCalledOnce();
		expect(tx.asset.update).toHaveBeenCalledWith({
			where: { id: 42 }, data: { status: 'DELETED' }, select: { id: true },
		});
		expect(tx.project.update).toHaveBeenCalledWith({
			where: { id: 7 }, data: { version: { increment: 1 } },
		});
		expect(tx.project.updateMany).toHaveBeenCalledWith({
			where: { id: 7, posterAssetId: 42 }, data: { posterAssetId: null },
		});
		expect(tx.orphanObject.upsert.mock.calls.map(([args]) => args.create)).toMatchObject([
			{ bucket: 'private', storageKey: 'poster.jpg', targetKind: 'EXACT' },
			{ bucket: 'public', storageKey: 'card.webp', targetKind: 'EXACT' },
		]);
	});

	it.each(['DELETING', 'DELETED'] as const)('resumes %s without a second edit', async (status) => {
		const { run, tx } = fixture(status);
		await run();
		expect(tx.project.update).not.toHaveBeenCalled();
		expect(tx.asset.update).toHaveBeenCalledTimes(status === 'DELETING' ? 1 : 0);
		expect(tx.orphanObject.upsert).toHaveBeenCalledTimes(2);
	});
});
