import { serializeAwards, type AwardLink } from '../../awards/serialization.js';
import { isTemporaryPosterName, publicationReadiness } from '@pcu/contracts';
import { videoPlaybackFields, type PlaybackJobView } from '../../../shared/video-playbacks.js';
import { projectRequiredAssets, type RequiredAssetsSource } from '../../../shared/project-required-assets.js';
import { effectiveProjectExternalLinks } from '../../../shared/project-external-links.js';
import type { Visibility } from '@pcu/contracts';
import { compareProjectVideos } from '../../../shared/project-video-order.js';
import type { AdminProjectDetail, AssetKind, Platform, ProjectStatus } from '@pcu/contracts';
import { effectiveIsIncomplete } from '../../../shared/project-completeness.js';
import { IMAGE_RENDITION_PROFILES } from '../../../shared/responsive-image.js';
import { publicObjectUrl } from '../../../shared/public-origin.js';

function canonicalProtectedAssetUrl(base: string, assetId: number, variant: 'original' | 'playback'): string {
	return `${base}/api/assets/${assetId}/download?variant=${variant}`;
}

type SerializableRepresentation = {
	role: string;
	bucket: string;
	objectKey: string;
	mimeType: string;
	state: string;
	sizeBytes: bigint;
	error?: string | null;
	width?: number | null;
	height?: number | null;
};

export type SerializableAsset = {
	playbackJobs?: PlaybackJobView[];
	id: number;
	kind: AssetKind;
	originalName: string;
	videoSortOrder?: number | null;
	createdAt?: Date;
	representations?: SerializableRepresentation[];
};

function representation(
	asset: { representations?: SerializableRepresentation[] },
	role: string,
): SerializableRepresentation | undefined {
	return asset.representations?.find((candidate) => candidate.role === role);
}

function playbackMimeFor(asset: SerializableAsset): string {
	return representation(asset, 'PLAYBACK')?.mimeType || 'video/mp4';
}

function playbackStatusFor(asset: SerializableAsset): 'PENDING' | 'READY' | 'FAILED' {
	const state = representation(asset, 'PLAYBACK')?.state;
	if (state === 'READY' || state === 'FAILED') return state;
	return 'PENDING';
}

function imageSourceFor(asset: {
	id?: number;
	kind?: string;
	originalName?: string;
	representations?: SerializableRepresentation[];
}) {
	const original = asset.representations?.find((candidate) => candidate.role === 'ORIGINAL');
	if (!original || original.state !== 'READY') throw new Error(`Asset ${asset.id ?? 'unknown'} has no READY original representation`);
	return {
		storageKey: original.objectKey,
		width: original.width,
		height: original.height,
	};
}

/** Serialize a project detail record to the API response shape */
export type SerializableProject = {
 exhibitionId?: number;
 awards?: AwardLink[];
 publicationRequested?: boolean;
 publicationStatus?: 'PRIVATE' | 'PUBLIC';
 version?: number;
	assetUploads?: RequiredAssetsSource['assetUploads'];
	publicationJob?: RequiredAssetsSource['publicationJob'];
	visibility: Visibility;
	id: number;
	title: string;
	slug: string;
	exhibition: { visibility: Visibility; year: number; isModificationEnabled?: boolean };
	summary: string;
	description: string;
	githubUrl: string;
	externalLinks?: unknown;
	platforms: Platform[];
	hardwareRequirements?: string;
	isIncomplete: boolean;
	status: ProjectStatus;
	sortOrder: number;
	posterAssetId: number | null;
	webglDisplayMode?: string;
	webglDisplayWidth?: number | null;
	webglDisplayHeight?: number | null;
	currentWebglDeploymentId?: string | null;
	currentWebglDeployment?: {
		id: string;
		projectId: number;
		publicBucket: string;
		publicPrefix: string;
		entryObjectKey: string;
		state: string;
		createdAt: Date;
	} | null;
	poster: {
		id?: number;
		kind: AssetKind;
		status: string;
		representations?: SerializableRepresentation[];
	} | null;
	members: { id: number; name: string; studentId: string; sortOrder: number; userId: number | null }[];
	assets: SerializableAsset[];
};

export function createProjectSerializer(
	baseUrl: string,
	publicDelivery?: { publicAssetOrigin: string; publicBucket: string },
) {
	const base = baseUrl.replace(/\/$/, '');
	function serializeImage(asset: Parameters<typeof imageSourceFor>[0]) {
		const original = asset.representations?.find((candidate) => candidate.role === 'ORIGINAL');
  if (original?.state === 'READY' && asset.id !== undefined && (!publicDelivery || original.bucket !== publicDelivery.publicBucket)) {
   return { ...(asset.kind === 'POSTER' && isTemporaryPosterName(asset.originalName) ? { isTemporaryPoster: true as const } : {}), original: { url: canonicalProtectedAssetUrl(base, asset.id, 'original'), ...(original.width != null ? { width: original.width } : {}), ...(original.height != null ? { height: original.height } : {}) }, renditions: [] };
  }
		if (!publicDelivery || !original || original.state !== 'READY' || original.bucket !== publicDelivery.publicBucket) {
			throw new Error(`Asset ${asset.id ?? 'unknown'} has no READY public ORIGINAL representation`);
		}
		return {
			...(asset.kind === 'POSTER' && isTemporaryPosterName(asset.originalName) ? { isTemporaryPoster: true as const } : {}),
			original: {
				url: publicObjectUrl(publicDelivery.publicAssetOrigin, original.objectKey),
				...(original.width != null ? { width: original.width } : {}),
				...(original.height != null ? { height: original.height } : {}),
			},
			renditions: IMAGE_RENDITION_PROFILES.flatMap((definition) => {
				const rendition = asset.representations?.find(
					(candidate) => candidate.role === definition.profile,
				);
				if (!publicDelivery || !rendition || rendition.state !== 'READY'
					|| rendition.bucket !== publicDelivery.publicBucket || rendition.height == null) return [];
				return [{
					profile: definition.profile,
					url: publicObjectUrl(publicDelivery.publicAssetOrigin, rendition.objectKey),
					width: rendition.width ?? definition.width,
					height: rendition.height,
				}];
			}),
		};
	}

	function serializeProjectDetail(project: SerializableProject): AdminProjectDetail {
		const deployment = project.currentWebglDeploymentId != null
			&& project.currentWebglDeployment?.id === project.currentWebglDeploymentId
			&& project.currentWebglDeployment.projectId === project.id
			&& project.currentWebglDeployment.state === 'READY'
			&& project.currentWebglDeployment.entryObjectKey.startsWith(
				project.currentWebglDeployment.publicPrefix,
			)
			&& publicDelivery?.publicBucket === project.currentWebglDeployment.publicBucket
			? project.currentWebglDeployment
			: undefined;
		const canonicalWebglUrl = deployment
			? publicObjectUrl(publicDelivery!.publicAssetOrigin, deployment.entryObjectKey)
			: undefined;
		const completenessPoster = project.poster
			? {
				kind: project.poster.kind,
				status: project.poster.status,
				hasReadyOriginal: representation(project.poster, 'ORIGINAL')?.state === 'READY',
			}
			: null;
		const videos = project.assets
			.filter((a) => a.kind === 'VIDEO')
			.filter((videoAsset) => representation(videoAsset, 'ORIGINAL')?.state === 'READY')
			.sort(compareProjectVideos)
			.map((videoAsset, index) => {
				const playbackStatus = playbackStatusFor(videoAsset);
				return {
					...videoPlaybackFields(videoAsset, canonicalProtectedAssetUrl(base, videoAsset.id, 'playback')),
					assetId: videoAsset.id,
					sortOrder: videoAsset.videoSortOrder ?? null,
					role: index === 0 ? 'MAIN' as const : 'ADDITIONAL' as const,
					...(playbackStatus === 'READY'
						? { url: canonicalProtectedAssetUrl(base, videoAsset.id, 'playback') }
						: {}),
					mimeType: playbackMimeFor(videoAsset),
					originalDownloadUrl: canonicalProtectedAssetUrl(base, videoAsset.id, 'original'),
					playbackStatus,
					playbackError: representation(videoAsset, 'PLAYBACK')?.error || undefined,
				};
			});
		const video = videos[0] ?? null;
		const attachments = project.assets.flatMap<NonNullable<AdminProjectDetail['attachments']>[number]>((asset) => {
			if (asset.kind !== 'DOCUMENT' && asset.kind !== 'ATTACHMENT') return [];
			const original = representation(asset, 'ORIGINAL');
			if (original?.state !== 'READY') return [];
			return [{
				assetId: asset.id,
				kind: asset.kind,
				originalName: asset.originalName,
				mimeType: original.mimeType || 'application/octet-stream',
				sizeBytes: Number(original.sizeBytes),
				downloadUrl: canonicalProtectedAssetUrl(base, asset.id, 'original'),
			}];
		});

		return {
			requiredAssets: projectRequiredAssets(project, publicDelivery?.publicBucket),
			id: project.id,
 exhibitionId: project.exhibitionId,
 awards: serializeAwards(project.awards, publicDelivery?.publicAssetOrigin ?? base, publicDelivery?.publicBucket ?? 'pcu-public'),
			visibility: project.visibility,
			exhibitionVisibility: project.exhibition.visibility,
			canChangeVisibility: false,
			title: project.title,
			slug: project.slug,
			year: project.exhibition.year,
			summary: project.summary || undefined,
			description: project.description || undefined,
			githubUrl: project.githubUrl || undefined,
			externalLinks: effectiveProjectExternalLinks(project),
			platforms: project.platforms,
			hardwareRequirements: project.hardwareRequirements ?? '',
			isIncomplete: effectiveIsIncomplete(project.isIncomplete, project.assets, completenessPoster),
			video,
			videos,
			status: project.status,
 publicationError: project.publicationJob?.state === 'FAILED' ? '파일 배치 작업을 완료하지 못했습니다. 필수 자료를 확인한 뒤 공개 제출 버튼으로 다시 시도하세요.' : undefined,
 publicationRequested: project.publicationRequested,
 publicationStatus: project.publicationStatus,
 version: project.version,
 publicationReadiness: publicationReadiness(project),
			sortOrder: project.sortOrder,
			posterAssetId: project.posterAssetId ?? undefined,
			poster: project.poster && project.poster.status === 'READY'
				&& representation(project.poster, 'ORIGINAL')?.state === 'READY'
				? serializeImage(project.poster)
				: undefined,
			webglDisplayMode: (project.webglDisplayMode ?? (project.webglDisplayWidth != null ? 'manual' : 'legacy')) as 'auto' | 'manual' | 'legacy',
			webglDisplayWidth: project.webglDisplayWidth ?? null,
			webglDisplayHeight: project.webglDisplayHeight ?? null,
			webglUrl: canonicalWebglUrl,
			webglDeployment: deployment && canonicalWebglUrl
				? {
					id: deployment.id,
					url: canonicalWebglUrl,
					createdAt: deployment.createdAt.toISOString(),
				}
				: undefined,
			members: project.members.map((m) => ({
				id: m.id,
				name: m.name,
				studentId: m.studentId,
				sortOrder: m.sortOrder,
				userId: m.userId,
			})),
			attachments,
			assets: project.assets.flatMap<AdminProjectDetail['assets'][number]>((a) => {
				if (a.kind === 'IMAGE' || a.kind === 'POSTER' || a.kind === 'THUMBNAIL') {
					const original = representation(a, 'ORIGINAL');
					if (original?.state !== 'READY') return [];
					return [{
						id: a.id,
						kind: a.kind,
						image: serializeImage(a),
						originalName: a.originalName,
						size: Number(original.sizeBytes),
					}];
				}
				// WEBGL is represented by the immutable deployment above. Exposing its
				// source asset as a generic downloadable asset would create a second,
				// independently deletable identity for the same deployment.
				if (a.kind === 'WEBGL') return [];
				const original = representation(a, 'ORIGINAL');
				if (original?.state !== 'READY') return [];
				if (a.kind === 'DOCUMENT' || a.kind === 'ATTACHMENT') return [{
					id: a.id, kind: a.kind, originalName: a.originalName, mimeType: original.mimeType,
					size: Number(original.sizeBytes), downloadUrl: canonicalProtectedAssetUrl(base, a.id, 'original'),
				}];
				const playbackStatus = a.kind === 'VIDEO' ? playbackStatusFor(a) : undefined;
				return [{
					id: a.id,
					kind: a.kind,
					...(a.kind === 'VIDEO' ? { videoSortOrder: a.videoSortOrder ?? null } : {}),
					url: canonicalProtectedAssetUrl(base, a.id, 'original'),
					originalDownloadUrl: a.kind === 'VIDEO'
						? canonicalProtectedAssetUrl(base, a.id, 'original')
						: undefined,
					playbackUrl: a.kind === 'VIDEO' && playbackStatus === 'READY'
						? canonicalProtectedAssetUrl(base, a.id, 'playback')
						: undefined,
					playbackStatus,
					playbackError: a.kind === 'VIDEO' ? representation(a, 'PLAYBACK')?.error || undefined : undefined,
					originalName: a.originalName,
					size: Number(original.sizeBytes),
				}];
			}),
		};
	}

	return { serializeProjectDetail };
}
