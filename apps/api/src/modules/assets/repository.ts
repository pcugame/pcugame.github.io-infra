import { publicationSnapshotInclude } from '../admin/project/publication.repository.js';
import { assertPublicationNotWorsened } from '../../shared/publication-policy.js';
import { normalizeIpTarget } from '@pcu/contracts';
import { normalizeProjectVideoOrder } from './video-order.js';
import {
	Prisma,
	type AssetKind,
	type AssetStatus,
	type PrismaClient,
} from '../../generated/prisma/client.js';
import { conflict } from '../../shared/errors.js';
import {
	ASSET_MUTATION_TRANSACTION_POLICY,
	type AssetMutationTransactionPolicy,
	withAssetMutationTransaction,
} from './mutation-transaction.js';
import { queueDurableDeletions } from '../orphan/outbox.js';
import type { Actor } from '../../application/http-input.js';
import { assertProjectWriteAccessInTransaction } from '../admin/project-access.service.js';

type LockedAsset = { id: number; kind: AssetKind; status: AssetStatus };
type DeletionTarget = { role: string; bucket: string; objectKey: string };

export function createAssetsRepository(
	client: PrismaClient,
	transactionPolicy: AssetMutationTransactionPolicy = ASSET_MUTATION_TRANSACTION_POLICY,
) {
	return {
		/** Canonical domain identity lookup; status is deliberately not hidden. */
		findAssetByIdForDownload(id: number) {
			return client.asset.findUnique({
				where: { id },
				include: {
                    playbackJobs: { where: { active: true }, include: { renditions: true } },
					project: {
						select: {
							creatorId: true,
							visibility: true,
							exhibition: {select:{visibility:true}},
							title: true,
							publicationStatus: true,
							status: true,
							members: {
								select: { id: true, userId: true, name: true, studentId: true, sortOrder: true },
								orderBy: [{ sortOrder: 'asc' }, { id: 'asc' }],
							},
							changeRequestDraft: {
								select: {
									actorId: true,
									state: true,
									project: { select: {
										creatorId: true,
										members: { select: { userId: true } },
									} },
								},
							},
						},
					},
					representations: {
						where: { role: { in: ['ORIGINAL', 'PLAYBACK', 'WEBGL_SOURCE'] } },
						select: { role: true, bucket: true, objectKey: true, state: true },
					},
				},
			});
		},

		/** Find an asset by ID with its project relation */
		async findAssetByIdWithProject(id: number) {
			const asset = await client.asset.findUnique({
				where: { id },
				include: { project: true },
			});
			if (!asset || asset.projectId === null || !asset.project) return null;
			return {
				id: asset.id,
				projectId: asset.projectId,
				project: { posterAssetId: asset.project.posterAssetId },
			};
		},

		/** Commit the status, related project changes and exact cleanup targets together. */
		commitAssetDeletion(id: number, projectId: number, actor: Actor) {
			return withAssetMutationTransaction(client, async (tx) => {
				// Repeat policy checks under the project lock on every serialization retry.
				await assertProjectWriteAccessInTransaction(tx, actor, projectId);
				const [asset] = await tx.$queryRaw<LockedAsset[]>(Prisma.sql`
					SELECT "id", "kind"::text AS "kind", "status"::text AS "status"
					FROM "assets" WHERE "id" = ${id} AND "project_id" = ${projectId}
					FOR UPDATE
				`);
				if (!asset) return null;

				const publication = await tx.project.findUniqueOrThrow({
					where: { id: projectId }, include: publicationSnapshotInclude,
				});
				if (publication.publicationStatus === 'PUBLIC') {
					assertPublicationNotWorsened(publication, {
						...publication,
						poster: publication.posterAssetId === id ? null : publication.poster,
						assets: publication.assets.filter((item) => item.id !== id),
					});
				}
				const submission = await tx.projectSubmission.findUnique({
					where: { projectId }, select: { state: true },
				});
				if (submission?.state === 'FINALIZING') {
					throw conflict('파일 배치 작업이 진행 중입니다. 완료 후 다시 시도하세요.');
				}
				if (submission?.state === 'PENDING' && asset.status !== 'DELETED') {
					const items = await tx.projectSubmissionItem.findMany({
						where: { resultAssetId: id }, select: { id: true },
					});
					for (const item of items) {
						await tx.projectSubmissionItem.update({
							where: { id: item.id }, data: { required: false, slot: `history:${item.id}` },
						});
					}
				}

				const representations = await tx.$queryRaw<DeletionTarget[]>(Prisma.sql`
					SELECT "role"::text AS "role", "bucket", "object_key" AS "objectKey"
					FROM "asset_representations" WHERE "asset_id" = ${id} ORDER BY "id" FOR UPDATE
				`);
				if (asset.status !== 'DELETED') {
					await tx.asset.update({ where: { id }, data: { status: 'DELETED' }, select: { id: true } });
					// Prior releases incremented version when entering DELETING.
					if (asset.status !== 'DELETING') {
						await tx.project.update({ where: { id: projectId }, data: { version: { increment: 1 } } });
					}
					if (asset.kind === 'VIDEO' && asset.status === 'READY') {
						await normalizeProjectVideoOrder(tx, projectId);
					}
					await tx.project.updateMany({
						where: { id: projectId, posterAssetId: id }, data: { posterAssetId: null },
					});
				}

				// A retry can requeue a lost task. The worker rechecks live references
				// after commit, including active uploads and pending build reviews.
				await queueDurableDeletions(tx, representations.map((representation) => ({
					bucket: representation.bucket,
					storageKey: representation.objectKey,
					targetKind: 'EXACT',
					reason: `asset-delete-representation-${representation.role.toLowerCase()}`,
				})));
				return { id, projectId };
			}, transactionPolicy);
		},

		/** Upsert a banned IP record */
		async upsertBannedIp(ip: string, reason: string) {
			// Historical mapped/expanded addresses may not use canonical storage.
			// Never recreate an automatic ban for an equivalent deactivated target.
			const disabled = await client.bannedIp.findMany({ where: { disabledAt: { not: null } } });
			for (const record of disabled) {
				try { if (normalizeIpTarget(record.ip) === ip) return record; } catch { /* Unrelated legacy input. */ }
			}
			return client.bannedIp.upsert({
				where: { ip },
				create: { ip, reason, source: 'AUTO' },
				update: {},
			});
		},

		/** Load all banned IPs (for in-memory cache init) */
		findAllBannedIps() {
			return client.bannedIp.findMany({ select: { ip: true, source: true, disabledAt: true } });
		},
	};
}
