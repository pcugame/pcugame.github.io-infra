import type { Prisma, PrismaClient } from '../../generated/prisma/client.js';

export type ObjectTargetKind = 'EXACT' | 'PREFIX';

export interface ObjectReference {
	bucket: string;
	targetKind: ObjectTargetKind;
	key: string;
	source: string;
}

export interface ObjectReferenceInventory {
	references: ObjectReference[];
	/** A malformed durable pointer makes deletion in that bucket fail closed. */
	unsafeBuckets: Set<string>;
}

export interface ObjectReferenceBuckets {
	publicBucket: string;
	protectedBucket: string;
}

export interface ObjectReferenceLogger {
	error(context: Record<string, unknown>, message: string): void;
}

interface ReferenceTrieNode {
	children: Map<string, ReferenceTrieNode>;
	exactCount: number;
	prefixCount: number;
	subtreeCount: number;
}

function createTrieNode(): ReferenceTrieNode {
	return {
		children: new Map(),
		exactCount: 0,
		prefixCount: 0,
		subtreeCount: 0,
	};
}

/**
 * Immutable, per-snapshot EXACT/PREFIX overlap index. Trie subtree counts make
 * prefix lookups independent of the total number of live references.
 */
export interface ObjectReferenceIndex {
	referencesTarget(
		target: Pick<ObjectReference, 'bucket' | 'targetKind' | 'key'>,
		options?: { ignoreSource?: string },
	): boolean;
}

export function createObjectReferenceIndex(
	inventory: ObjectReferenceInventory,
): ObjectReferenceIndex {
	const roots = new Map<string, ReferenceTrieNode>();
	const referencesBySource = new Map<string, ObjectReference[]>();

	for (const reference of inventory.references) {
		let root = roots.get(reference.bucket);
		if (!root) {
			root = createTrieNode();
			roots.set(reference.bucket, root);
		}
		let node = root;
		node.subtreeCount++;
		for (const character of reference.key) {
			let child = node.children.get(character);
			if (!child) {
				child = createTrieNode();
				node.children.set(character, child);
			}
			node = child;
			node.subtreeCount++;
		}
		if (reference.targetKind === 'EXACT') node.exactCount++;
		else node.prefixCount++;

		const sourceReferences = referencesBySource.get(reference.source) ?? [];
		sourceReferences.push(reference);
		referencesBySource.set(reference.source, sourceReferences);
	}

	function overlapCount(
		target: Pick<ObjectReference, 'bucket' | 'targetKind' | 'key'>,
	): number {
		const root = roots.get(target.bucket);
		if (!root) return 0;
		if (target.targetKind === 'PREFIX' && target.key.length === 0) {
			return root.subtreeCount;
		}

		let node = root;
		let ancestorPrefixCount = root.prefixCount;
		for (let index = 0; index < target.key.length; index++) {
			const child = node.children.get(target.key[index]!);
			if (!child) return ancestorPrefixCount;
			node = child;
			if (target.targetKind === 'EXACT') {
				ancestorPrefixCount += node.prefixCount;
			} else if (index < target.key.length - 1) {
				ancestorPrefixCount += node.prefixCount;
			}
		}

		return target.targetKind === 'EXACT'
			? ancestorPrefixCount + node.exactCount
			: ancestorPrefixCount + node.subtreeCount;
	}

	return {
		referencesTarget(target, options = {}) {
			if (inventory.unsafeBuckets.has(target.bucket)) return true;
			const total = overlapCount(target);
			if (total === 0) return false;
			if (!options.ignoreSource) return true;
			const ignored = referencesBySource.get(options.ignoreSource)
				?.filter((reference) => targetsOverlap(reference, target)).length ?? 0;
			return total > ignored;
		},
	};
}

/**
 * Reference writers and deletion claimers take the same transaction-scoped
 * PostgreSQL advisory lock. Keeping one global lock makes EXACT/PREFIX overlap
 * ordering unambiguous; it is held only for the short database transaction and
 * never while object storage is called.
 */
export const OBJECT_REFERENCE_CLAIM_LOCK_ID = BigInt('5783552944012313923');

export function targetsOverlap(
	left: Pick<ObjectReference, 'bucket' | 'targetKind' | 'key'>,
	right: Pick<ObjectReference, 'bucket' | 'targetKind' | 'key'>,
): boolean {
	if (left.bucket !== right.bucket) return false;
	if (left.targetKind === 'EXACT' && right.targetKind === 'EXACT') {
		return left.key === right.key;
	}
	if (left.targetKind === 'PREFIX' && right.targetKind === 'PREFIX') {
		return left.key.startsWith(right.key) || right.key.startsWith(left.key);
	}
	const prefix = left.targetKind === 'PREFIX' ? left.key : right.key;
	const exact = left.targetKind === 'EXACT' ? left.key : right.key;
	return exact.startsWith(prefix);
}

/**
 * Authoritative inventory for every live object pointer. Asset rows remain live
 * until their state reaches DELETED; upload intents bridge the PUT-to-commit gap.
 */
export async function collectObjectReferences(
	client: Pick<
		PrismaClient,
		| 'asset'
		| 'project'
		| 'assetUploadSession'
		| 'uploadIntent'
	> & Partial<Pick<PrismaClient, 'votePoster' | 'videoPlaybackRendition'>>,
	buckets: ObjectReferenceBuckets,
	logger: ObjectReferenceLogger,
): Promise<ObjectReferenceInventory> {
	const [assets, projects, activeSessions, intents] = await Promise.all([
		client.asset.findMany({
			where: { status: { not: 'DELETED' } },
			select: {
				id: true,
				representations: {
					where: { state: { not: 'DELETED' } },
					select: { id: true, role: true, bucket: true, objectKey: true },
				},
			},
		}),
		client.project.findMany({
			where: { currentWebglDeploymentId: { not: null } },
			select: {
				id: true,
				currentWebglDeploymentId: true,
				currentWebglDeployment: {
					select: {
						id: true, state: true, publicBucket: true, publicPrefix: true, entryObjectKey: true,
						sourceRepresentation: { select: { role: true, state: true, bucket: true, objectKey: true } },
					},
				},
			},
		}),
		client.assetUploadSession.findMany({
			// The correction tool also runs on databases predating build review.
			// Exclude only terminal states shared by every schema, protecting new states by default.
			where: { state: { notIn: ['READY', 'REJECTED', 'CANCELLED', 'EXPIRED'] } },
			select: { id: true, bucket: true, objectKey: true },
		}),
		client.uploadIntent.findMany({
			where: { state: { in: ['PREPARED', 'UPLOADED'] } },
			select: { id: true, bucket: true, storageKey: true },
		}),
	]);

	const references: ObjectReference[] = [];
	if (client.votePoster) for (const p of await client.votePoster.findMany()) references.push({ bucket: p.bucket, targetKind: 'EXACT', key: p.objectKey, source: `vote-poster:${p.id}` });
    if (client.videoPlaybackRendition) for (const r of await client.videoPlaybackRendition.findMany({ where: { state: { not: 'DELETED' } } })) {
        references.push({ bucket: r.bucket, targetKind: 'EXACT', key: r.objectKey, source: `video-playback:${r.id}` });
    }
	const unsafeBuckets = new Set<string>();
	for (const asset of assets) {
		for (const representation of asset.representations ?? []) {
			references.push({
				bucket: representation.bucket,
				targetKind: 'EXACT',
				key: representation.objectKey,
				source: `asset:${asset.id}:representation:${representation.role}:${representation.id}`,
			});
		}
	}

	for (const project of projects) {
		const deployment = project.currentWebglDeployment;
		const source = deployment?.sourceRepresentation;
		if (!deployment || deployment.id !== project.currentWebglDeploymentId
			|| deployment.state !== 'READY' || deployment.publicBucket !== buckets.publicBucket
			|| !source || source.role !== 'WEBGL_SOURCE' || source.state !== 'READY'
			|| !source.bucket.trim() || !source.objectKey.trim()
			|| !deployment.publicPrefix.endsWith('/')
			|| !deployment.entryObjectKey.startsWith(deployment.publicPrefix)) {
			unsafeBuckets.add(buckets.publicBucket);
			unsafeBuckets.add(buckets.protectedBucket);
			logger.error(
				{ projectId: project.id },
				'Malformed canonical WebGL deployment encountered; WebGL bucket deletion is disabled',
			);
			continue;
		}
		references.push({
			bucket: deployment.sourceRepresentation.bucket,
			targetKind: 'EXACT',
			key: deployment.sourceRepresentation.objectKey,
			source: `project:${project.id}:webgl:${deployment.id}:source`,
		});
		references.push({
			bucket: deployment.publicBucket,
			targetKind: 'PREFIX',
			key: deployment.publicPrefix,
			source: `project:${project.id}:webgl:${deployment.id}:site`,
		});
	}
	for (const session of activeSessions) {
		references.push({
			bucket: session.bucket,
			targetKind: 'EXACT',
			key: session.objectKey,
			source: `upload-session:${session.id}:active`,
		});
	}
	for (const intent of intents) {
		references.push({
			bucket: intent.bucket,
			targetKind: 'EXACT',
			key: intent.storageKey,
			source: `upload-intent:${intent.id}`,
		});
	}

	return { references, unsafeBuckets };
}

export function createObjectReferenceResolver(
	client: Parameters<typeof collectObjectReferences>[0],
	buckets: ObjectReferenceBuckets,
	logger: ObjectReferenceLogger,
) {
	return {
		collect: () => collectObjectReferences(client, buckets, logger),
		async isReferenced(target: { bucket: string; targetKind: ObjectTargetKind; key: string }) {
			return createObjectReferenceIndex(
				await collectObjectReferences(client, buckets, logger),
			).referencesTarget(target);
		},
	};
}

/**
 * Reference writers call this inside their transaction. A claimed overlapping
 * deletion forces the writer to retry instead of committing a pointer to a key
 * that may already be in flight to object storage.
 */
export async function assertNoDeletionClaim(
	tx: Pick<Prisma.TransactionClient, '$queryRaw'>,
	target: { bucket: string; key: string; targetKind?: ObjectTargetKind },
): Promise<void> {
	const targetKind = target.targetKind ?? 'EXACT';
	const overlapping = targetKind === 'EXACT'
		? await tx.$queryRaw<Array<{ id: number; activelyClaimed: boolean }>>`
			WITH object_reference_lock AS MATERIALIZED (
				SELECT pg_advisory_xact_lock(${OBJECT_REFERENCE_CLAIM_LOCK_ID})
			)
			SELECT
				orphan."id",
				(
					orphan."state" = 'DELETE_CLAIMED'::"OrphanState"
					AND orphan."claim_until" > clock_timestamp()
				) AS "activelyClaimed"
			FROM "orphan_objects" AS orphan
			CROSS JOIN object_reference_lock
			WHERE orphan."bucket" = ${target.bucket}
				AND (
					(orphan."target_kind" = 'EXACT'::"OrphanTargetKind" AND orphan."storage_key" = ${target.key})
					OR (
						orphan."target_kind" = 'PREFIX'::"OrphanTargetKind"
						AND LEFT(${target.key}, LENGTH(orphan."storage_key")) = orphan."storage_key"
					)
				)
			FOR UPDATE OF orphan
		`
		: await tx.$queryRaw<Array<{ id: number; activelyClaimed: boolean }>>`
			WITH object_reference_lock AS MATERIALIZED (
				SELECT pg_advisory_xact_lock(${OBJECT_REFERENCE_CLAIM_LOCK_ID})
			)
			SELECT
				orphan."id",
				(
					orphan."state" = 'DELETE_CLAIMED'::"OrphanState"
					AND orphan."claim_until" > clock_timestamp()
				) AS "activelyClaimed"
			FROM "orphan_objects" AS orphan
			CROSS JOIN object_reference_lock
			WHERE orphan."bucket" = ${target.bucket}
				AND (
					(
						orphan."target_kind" = 'EXACT'::"OrphanTargetKind"
						AND LEFT(orphan."storage_key", LENGTH(${target.key})) = ${target.key}
					)
					OR (
						orphan."target_kind" = 'PREFIX'::"OrphanTargetKind"
						AND (
							LEFT(orphan."storage_key", LENGTH(${target.key})) = ${target.key}
							OR LEFT(${target.key}, LENGTH(orphan."storage_key")) = orphan."storage_key"
						)
					)
				)
			FOR UPDATE OF orphan
		`;
	if (overlapping.some((row) => row.activelyClaimed)) {
		throw new Error(`Object deletion claim overlaps new reference: ${target.bucket}/${target.key}`);
	}
}
