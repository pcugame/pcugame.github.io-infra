import type { VideoPlaybackQuality } from '@pcu/contracts';
import type { createBanMutationQueue } from '../../shared/ban-mutation-queue.js';
import { attachmentContentDisposition, buildGameDownloadFilename, normalizeIpTarget } from '@pcu/contracts';
import type { AssetKind, UserRole, Visibility } from '@pcu/contracts';
import type { Actor } from '../../application/http-input.js';
import type { HttpResponseDescriptor } from '../../shared/response-descriptor.js';
import { AppError, notFound, forbidden, unauthorized } from '../../shared/errors.js';
import type { DownloadRateLimitResult } from '../../shared/download-rate-limit.js';
import {
	authorizeAssetDelivery,
	type AssetDeliveryAction,
} from './delivery-policy.js';
import {
	resolveDownloadRepresentation,
	type AssetDownloadIdentity,
	type AssetDownloadVariant,
} from './download-resolver.js';

export type { AssetDownloadVariant } from './download-resolver.js';

type ProtectedAssetAccessUser = {
	id: number;
	role: UserRole;
};

type ProtectedAssetAccessRecord = {
	kind: string;
	project: {
		creatorId: number;
		visibility?: Visibility;
		exhibition?: {visibility: Visibility};
		status: string;
 publicationStatus?: 'PRIVATE' | 'PUBLIC';
		members: { userId: number | null }[];
	};
};

interface ProtectedAssetDownloadRecord extends AssetDownloadIdentity {
	originalName?: string;
	projectId: number | null;
	project: (ProtectedAssetAccessRecord['project'] & {
		title: string;
		members: {
			id: number;
			userId: number | null;
			name: string;
			studentId: string;
			sortOrder: number;
		}[];
	}) | null;
}

interface AssetDeletionLookup {
	id: number;
	projectId: number;
	project: { posterAssetId: number | null };
}

interface AssetDeletionClaim {
	id: number;
	projectId: number;
	kind: AssetKind;
	previousStatus: 'PENDING' | 'VERIFYING' | 'PROCESSING' | 'READY' | 'DELETING' | 'DELETED' | 'FAILED';
	alreadyDeleted: boolean;
}

export interface AssetsServiceDependencies {
	mutateBan?: ReturnType<typeof createBanMutationQueue>;
	presignTtlSec?: number;
	presign(
		bucket: string,
		key: string,
		options?: { ttlSec?: number; responseContentDisposition?: string },
	): Promise<string>;
	wakeDeletionWorker(): void;
	loadProjectWithAccess(actor: Actor, projectId: number): Promise<unknown>;
	downloadLimiter: {
		add(ip: string): void;
		check(ip: string, principalScope?: string): DownloadRateLimitResult | 'ok' | 'ban';
	};
	logger: {
		info(context: Record<string, unknown>, message: string): void;
		warn?(context: Record<string, unknown>, message: string): void;
		error(context: Record<string, unknown>, message: string): void;
	};
	repository: {
		findAssetByIdForDownload(id: number): Promise<ProtectedAssetDownloadRecord | null>;
		upsertBannedIp(ip: string, reason: string): Promise<{ disabledAt: Date | null }>;
		findAssetByIdWithProject(id: number): Promise<AssetDeletionLookup | null>;
		claimAssetForDeletion(id: number, actor?: Actor): Promise<AssetDeletionClaim | null>;
		completeAssetDeletion(
			claim: AssetDeletionClaim,
			outbox: { reason: string },
		): Promise<void>;
	};
}

export interface BannedIpStartupGate {
	assertIpAllowed(ip: string): void;
	warm(ips: string[]): void;
	add(ip: string): void;
	remove(ip: string): void;
	check(ip: string, principalScope?: string): DownloadRateLimitResult;
	isReady(): boolean;
}

/**
 * Protected downloads fail closed until the context-owned startup warmup has
 * atomically installed the DB snapshot. A constructed/registered app can never
 * interpret an uninitialized empty set as "no banned IPs".
 */
export function createBannedIpStartupGate(limiter: {
	assertIpAllowed(ip: string): void;
	loadBannedIps(ips: string[]): void;
	addBan(ip: string): void;
	removeBan(ip: string): void;
	check(ip: string, principalScope?: string): DownloadRateLimitResult;
}): BannedIpStartupGate {
	let ready = false;
	function assertReady() {
		if (!ready) {
			throw new AppError(
				503,
				'Protected downloads are unavailable until the banned-IP cache is ready.',
				'BANNED_IP_CACHE_UNAVAILABLE',
			);
		}
	}
	return {
		assertIpAllowed(ip) {
			assertReady();
			limiter.assertIpAllowed(ip);
		},
		warm(ips) {
			limiter.loadBannedIps(ips);
			ready = true;
		},
		add: (ip) => limiter.addBan(ip),
		remove: (ip) => limiter.removeBan(ip),
		check(ip, principalScope) {
			assertReady();
			return limiter.check(ip, principalScope);
		},
		isReady: () => ready,
	};
}

/** Explicit startup owner. A DB failure is fatal and remains rejected. */
export function createBannedIpWarmup(deps: {
	repository: { findAllBannedIps(): Promise<{ ip: string; source?: string; disabledAt?: Date | null }[]> };
	autoIpBanEnabled?: boolean;
	gate: Pick<BannedIpStartupGate, 'warm'>;
	logger: { info(value: unknown, message?: string): void; error(value: unknown, message?: string): void };
}): { start(): Promise<void> } {
	let startPromise: Promise<void> | undefined;
	return {
		start() {
			startPromise ??= (async () => {
				try {
					const banned = (await deps.repository.findAllBannedIps()).filter((row) => !row.disabledAt && (row.source !== 'AUTO' || deps.autoIpBanEnabled));
					deps.gate.warm(banned.map(({ ip }) => ip));
					deps.logger.info({ count: banned.length }, 'Loaded banned IP cache');
				} catch (error) {
					deps.logger.error(error, 'Banned IP cache warmup failed; aborting startup');
					throw error;
				}
			})();
			return startPromise;
		},
	};
}

export function canStreamProtectedAsset(
	asset: ProtectedAssetAccessRecord,
	user?: ProtectedAssetAccessUser,
): boolean {
	return authorizeAssetDelivery({ action: 'DOWNLOAD_ORIGINAL', asset, actor: user });
}

function actionFor(variant: AssetDownloadVariant): AssetDeliveryAction {
	return variant === 'playback' ? 'DOWNLOAD_PLAYBACK' : 'DOWNLOAD_ORIGINAL';
}

async function grantProtectedAssetDownload(
	deps: AssetsServiceDependencies,
	asset: ProtectedAssetDownloadRecord,
	variant: AssetDownloadVariant,
	clientIp: string,
	user: ProtectedAssetAccessUser | undefined,
	profile?: 'native' | 'cap60' | 'cap30',
	quality?: VideoPlaybackQuality,
): Promise<HttpResponseDescriptor> {
	if (!asset.project || asset.projectId === null) {
		throw new AppError(500, 'Protected asset has no project identity', 'INTERNAL_ERROR');
	}
	const action = actionFor(variant);
	if (!authorizeAssetDelivery({ action, asset: { ...asset, project: asset.project }, actor: user })) {
		if (!user) throw unauthorized();
		throw forbidden('Not allowed to access this asset');
	}
	const representation = resolveDownloadRepresentation(asset, variant, profile, quality);

	clientIp = normalizeIpTarget(clientIp);
	const principalScope = user
		? `user:${user.id}:${action}:${asset.id}`
		: `anonymous:${clientIp}:${action}:${asset.id}`;
	const result = deps.downloadLimiter.check(clientIp, principalScope);
	if (result !== 'ok' && result !== 'ban' && result.status === 'rate_limited') {
		throw new AppError(
			429,
			'Too many protected download requests. Try again later.',
			'RATE_LIMITED',
			{ retryAfterSec: result.retryAfterSec },
		);
	}
	if (result === 'ban' || (result !== 'ok' && result.status === 'abuse_ceiling')) {
		const persist = async () => {
			const record = await deps.repository.upsertBannedIp(clientIp, 'Protected download IP abuse ceiling exceeded');
			if (record.disabledAt !== null) {
				throw new AppError(429, 'Too many protected download requests. Try again later.', 'RATE_LIMITED');
			}
			deps.downloadLimiter.add(clientIp);
		};
		await (deps.mutateBan ? deps.mutateBan(persist) : persist());
		throw forbidden('Your IP has been blocked due to excessive download requests. Contact an administrator.');
	}

	const downloadOptions = asset.kind === 'GAME'
		? {
			ttlSec: deps.presignTtlSec ?? 60,
			responseContentDisposition: attachmentContentDisposition(
				buildGameDownloadFilename(asset.project.title, asset.project.members).filename,
			),
		}
		: { ttlSec: deps.presignTtlSec ?? 60, ...((asset.kind === 'DOCUMENT' || asset.kind === 'ATTACHMENT') ? { responseContentDisposition: attachmentContentDisposition(asset.originalName ?? `material-${asset.id}`) } : {}) };
	const url = await deps.presign(
		representation.bucket,
		representation.objectKey,
		downloadOptions,
	);
	return { status: 302, headers: { 'Referrer-Policy': 'no-referrer' }, location: url };
}

export async function downloadAssetById(
	deps: AssetsServiceDependencies,
	assetId: number,
	variant: AssetDownloadVariant,
	clientIp: string,
	user: ProtectedAssetAccessUser | undefined,
	profile?: 'native' | 'cap60' | 'cap30',
	quality?: VideoPlaybackQuality,
): Promise<HttpResponseDescriptor> {
	const asset = await deps.repository.findAssetByIdForDownload(assetId);
	if (!asset) throw notFound('Asset not found');
	return grantProtectedAssetDownload(deps, asset, variant, clientIp, user, profile, quality);
}

/** Delete an asset using a locked DB identity claim around storage I/O. */
export async function deleteAsset(
	deps: AssetsServiceDependencies,
	assetId: number,
	actor: Actor,
) {
	const lookup = await deps.repository.findAssetByIdWithProject(assetId);
	if (!lookup) throw notFound('Asset not found');
	await deps.loadProjectWithAccess(actor, lookup.projectId);

	const asset = await deps.repository.claimAssetForDeletion(assetId, actor);
	if (!asset) throw notFound('Asset not found');
	await deps.repository.completeAssetDeletion(asset, {
		reason: 'asset-delete',
	});

	// The transaction above owns durability. The request only coalesces a worker
	// wake and never waits for the global orphan backlog.
	deps.wakeDeletionWorker();

	return { projectId: asset.projectId };
}

export function createAssetsService(deps: AssetsServiceDependencies) {
	return {
		downloadAssetById: (
			assetId: number,
			variant: AssetDownloadVariant,
			clientIp: string,
			user: ProtectedAssetAccessUser | undefined,
			profile?: 'native' | 'cap60' | 'cap30',
			quality?: VideoPlaybackQuality,
		) => downloadAssetById(deps, assetId, variant, clientIp, user, profile, quality),
		deleteAsset: (assetId: number, actor: Actor) => deleteAsset(deps, assetId, actor),
	};
}
