import type { Award } from './awards.js';
import type { PublicationStatus, PublicationReadiness, PublicationCommand } from './publication.js';
import type { ExternalLink } from './external-links.js';
import type { Visibility } from './enums.js';
import type { AssetKind, AssetPlaybackStatus, Platform, ProjectStatus } from './enums.js';
import type { ProjectVideo } from './public.js';
import type { ResponsiveImage } from './responsive-image.js';
import type { ProjectAttachment } from './public.js';

export type UpdateProjectRequest = {
 publication?: PublicationCommand;
	platforms?: Platform[];
	visibility?: Visibility;
	title?: string;
	summary?: string;
	description?: string;
	externalLinks?: ExternalLink[];
	hardwareRequirements?: string;
	isIncomplete?: boolean;
	status?: Exclude<ProjectStatus, 'DRAFT'>;
	sortOrder?: number;
};

/** Readiness and active upload/processing are independent during replacement uploads. */
export type RequiredAssetStatus = { ready: boolean; processing: boolean; failed?: boolean };
export type ProjectRequiredAssets = {
	nativeBuild: RequiredAssetStatus;
	webBuild: RequiredAssetStatus;
	video: RequiredAssetStatus;
	poster: RequiredAssetStatus;
	readyCount: number;
	totalCount: 4;
	complete: boolean;
};

export type AdminProjectItem = {
 awards?: Award[];
 publicationRequested?: boolean;
 publicationError?: string;
 publicationStatus?: PublicationStatus;
 version?: number;
 publicationReadiness?: PublicationReadiness;
	/** Older API releases omit this summary. Video readiness requires playable output. */
	requiredAssets?: ProjectRequiredAssets;
	canChangeVisibility: boolean;
	exhibitionVisibility: Visibility;
	visibility: Visibility;
	isModificationEnabled?: boolean;
	canEdit?: boolean;
	canDelete?: boolean;
	canRequestChange?: boolean;
	id: number;
	title: string;
	slug: string;
	year: number;
	isIncomplete: boolean;
	status: ProjectStatus;
	createdByUserName?: string;
	memberNames: string[];
	memberStudentIds: string[];
	updatedAt: string;
};

export type AdminProjectListSort = 'createdAt' | 'title' | 'year' | 'status';
export type SortOrder = 'asc' | 'desc';

export type AdminProjectListQuery = {
	page?: number;
	limit?: number;
	search?: string;
	year?: number;
	status?: ProjectStatus;
	sort?: AdminProjectListSort;
	order?: SortOrder;
};

export type BulkUpdateProjectStatusRequest = {
	ids: number[];
	status: Exclude<ProjectStatus, 'DRAFT'>;
};

export type BulkDeleteProjectsRequest = {
	ids: number[];
};

export type SetProjectPosterRequest = {
	assetId: number;
};

export type PaginationInfo = {
	page: number;
	limit: number;
	totalItems: number;
	totalPages: number;
	hasNextPage: boolean;
	hasPreviousPage: boolean;
};

export type AdminProjectListResponse = {
	items: AdminProjectItem[];
	pagination: PaginationInfo;
};

export type AdminProjectDetail = {
 exhibitionId?: number;
 awards?: Award[];
 publicationRequested?: boolean;
 publicationError?: string;
 publicationStatus?: PublicationStatus;
 version?: number;
 publicationReadiness?: PublicationReadiness;
	/** Older API releases omit this summary. Video readiness requires playable output. */
	requiredAssets?: ProjectRequiredAssets;
	canChangeVisibility: boolean;
	exhibitionVisibility: Visibility;
	visibility: Visibility;
	isModificationEnabled?: boolean;
	canEdit?: boolean;
	canDelete?: boolean;
	canRequestChange?: boolean;
	id: number;
	title: string;
	slug: string;
	year: number;
	summary?: string;
	description?: string;
	externalLinks?: ExternalLink[];
	hardwareRequirements?: string;
	githubUrl?: string;
	platforms: Platform[];
	isIncomplete: boolean;
	video: ProjectVideo | null;
	videos: ProjectVideo[];
	status: ProjectStatus;
	sortOrder: number;
	posterAssetId?: number;
	poster?: ResponsiveImage;
	canEditWebglDisplay?: boolean;
	canUploadPoster?: boolean;
	webglDisplayMode?: 'auto' | 'manual' | 'legacy';
	webglDisplayWidth?: number | null;
	webglDisplayHeight?: number | null;
	webglUrl?: string;
	webglDeployment?: {
		id: string;
		url: string;
		createdAt: string;
	};
	members: { id: number; name: string; studentId: string; sortOrder: number; userId: number | null }[];
	assets: Array<({
		id: number;
		kind: Extract<AssetKind, 'THUMBNAIL' | 'IMAGE' | 'POSTER'>;
		image: ResponsiveImage;
		originalName: string;
		size: number;
	} | {
		id: number;
		kind: Extract<AssetKind, 'GAME' | 'VIDEO'>;
		videoSortOrder?: number | null;
		url: string;
		originalDownloadUrl?: string;
		playbackUrl?: string;
		playbackStatus?: AssetPlaybackStatus;
		playbackError?: string;
		originalName: string;
		size: number;
	} | {
		id: number;
		kind: Extract<AssetKind, 'DOCUMENT' | 'ATTACHMENT'>;
		originalName: string;
		mimeType: string;
		size: number;
		downloadUrl: string;
	})>;
	/** Omitted by older API releases; clients treat it as an empty list. */
	attachments?: ProjectAttachment[];
};

export type SubmitProjectPayload = {
 allowDuplicateTitle?: boolean;
	platforms?: Platform[];
	visibility?: Visibility;
	exhibitionId: number;
	title: string;
	summary?: string;
	description?: string;
	externalLinks?: ExternalLink[];
	hardwareRequirements?: string;
	members: { name: string; studentId: string; sortOrder?: number; userId?: number }[];
	manifest: ProjectSubmissionManifestItem[];
};

export type ProjectSubmissionManifestItem = {
	kind: 'GAME' | 'WEBGL' | 'VIDEO' | 'IMAGE' | 'POSTER' | 'DOCUMENT' | 'ATTACHMENT';
	slot: string;
	clientToken: string;
	required: true;
};

export type ProjectSubmissionItemStatus = ProjectSubmissionManifestItem & {
	id: string;
	state: 'EXPECTED' | 'UPLOADING' | 'VERIFYING' | 'READY' | 'FAILED' | 'CANCELLED';
	awaitingReview?: boolean;
	sessionId?: string;
	generation?: number;
	failureReason?: string;
	playbackState?: 'READY' | 'FAILED';
	playbackError?: string;
};

export type ProjectSubmissionStatusResponse = {
	submissionId: string;
	projectId: number;
	projectStatus: ProjectStatus;
	state: 'PENDING' | 'FINALIZING' | 'PUBLISHED' | 'CANCELLED';
	publicationState?: 'PENDING' | 'PROCESSING' | 'COMPLETED' | 'FAILED' | 'CANCELLED';
	publicationError?: string;
	items: ProjectSubmissionItemStatus[];
};

export type ProjectSubmissionAuditResponse = {
	draftProjects: number;
	pendingSubmissions: number;
	finalizingSubmissions: number;
	activePublicationJobs: number;
};

export type SubmitProjectResponse = {
	id: number;
	slug: string;
	year: number;
	status: 'DRAFT';
	submissionId: string;
	items: ProjectSubmissionItemStatus[];
	adminEditUrl: string;
	publicUrl?: string;
};

export type AddMemberRequest = {
	name: string;
	studentId: string;
	sortOrder?: number;
};

export type UpdateMemberRequest = {
	name?: string;
	studentId?: string;
	sortOrder?: number;
};

export type SwapProjectMembersRequest = {
	memberIdA: number;
	memberIdB: number;
};

export type SetProjectVideoOrderRequest = { expectedOrder: number[]; order: number[] };
