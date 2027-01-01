// Shared API contract types and runtime transport schemas between apps/api and apps/web.

export type { AssetKind, AssetPlaybackStatus, Platform, ProjectStatus, UserRole, Visibility } from './enums.js';
export { RESPONSIVE_IMAGE_PROFILES, isTemporaryPosterName } from './responsive-image.js';
export type { ResponsiveImage, ResponsiveImageProfile } from './responsive-image.js';

export {
	attachmentContentDisposition,
	buildGameDownloadFilename,
	GAME_DOWNLOAD_FALLBACK_FILENAME,
	MAX_NEW_PROJECT_TITLE_BYTES,
	MAX_PORTABLE_FILENAME_BYTES,
	sanitizeFilenameComponent,
	utf8ByteLength,
	validateUploadFilename,
} from './filename-policy.js';
export type {
	FilenameValidationReason,
	FilenameValidationReasonCode,
	GameDownloadMember,
} from './filename-policy.js';

export type {
	ApiErrorCode,
	AuthUser,
	DevAuthErrorScenario,
	DevAuthLoginErrorRequest,
	DevAuthLoginRequest,
	GoogleAuthRequest,
	GoogleAuthResponse,
	LogoutResponse,
	MeResponse,
} from './auth.js';

export type {
	ProjectVideo,
	PublicExhibition,
	PublicExhibitionProjectsResponse,
	PublicProjectCard,
	PublicProjectDetailResponse,
	PublicProjectImage,
	ProjectAttachment,
	PublicUploadConfig,
	PublicProjectMember,
	PublicYearItem,
	PublicYearListResponse,
	PublicYearProjectsResponse,
} from './public.js';

export type {
	AdminExhibitionItem,
	CreateExhibitionRequest,
	UpdateExhibitionRequest,
} from './admin-exhibitions.js';

export type {
	AddMemberRequest,
	AdminProjectDetail,
	AdminProjectItem,
	ProjectRequiredAssets,
	RequiredAssetStatus,
	AdminProjectListQuery,
	AdminProjectListResponse,
	AdminProjectListSort,
	BulkDeleteProjectsRequest,
	BulkUpdateProjectStatusRequest,
	PaginationInfo,
	SetProjectPosterRequest,
	SetProjectVideoOrderRequest,
	SortOrder,
	SubmitProjectPayload,
	SubmitProjectResponse,
	ProjectSubmissionManifestItem,
	ProjectSubmissionItemStatus,
	ProjectSubmissionStatusResponse,
	ProjectSubmissionAuditResponse,
	SwapProjectMembersRequest,
	UpdateMemberRequest,
	UpdateProjectRequest,
} from './admin-projects.js';

export type {
	BannedIpItem,
	BannedIpListResponse,
	SiteSettingsData,
	UpdateSiteSettingsRequest,
} from './admin-settings.js';

export type {
	ExportFileStatus,
	ExportAssetKind,
	ExportPhase,
	ExportProgress,
	ExportProgressFile,
	ExportJobState,
	ExportResult,
	ExportStartResponse,
	ExportStatusResponse,
	ImportExecuteResult,
	ImportPreviewExhibition,
	ImportPreviewResult,
} from './admin-import-export.js';

export type {
	DirectAssetUploadCreation,
	DirectAssetUploadCreationLookup,
	DirectAssetUploadCompletionResponse,
	DirectAssetUploadCompleteRequest,
	DirectAssetUploadCreateRequest,
	DirectAssetUploadStatus,
	DirectAssetUploadKind,
	DirectAssetUploadOwner,
	DirectAssetUploadPart,
	DirectAssetUploadPartUrlsRequest,
	DirectAssetUploadPartUrlsResponse,
	DirectUploadSourceIdentity,
	UploadKind,
} from './game-upload.js';
export {
	DirectAssetUploadCreationSchema,
	DirectAssetUploadCreationLookupSchema,
	DirectAssetUploadCompletionResponseSchema,
	DirectAssetUploadPartUrlsResponseSchema,
	DirectAssetUploadStatusSchema,
	DirectAssetUploadCreateRequestSchema,
	DirectAssetUploadPartUrlsRequestSchema,
	DirectAssetUploadCompleteRequestSchema,
	DIRECT_UPLOAD_BROWSER_PART_BATCH_SIZE,
	DIRECT_UPLOAD_PART_CAPABILITY_BATCH_MAX,
} from './game-upload.js';

export * from './external-links.js';
export * from './schemas.js';
export * from './response-schemas.js';

export * from './project-changes.js';
export * from './project-change-schemas.js';

export { normalizeIpTarget, compileIpTarget } from './ip-target.js';
export type { CreateBannedIpRequest, BannedIpSource } from './admin-settings.js';

export { VisibilitySchema } from './schemas.js';
export * from './webgl-play.js';

export * from './webgl-display.js';
export * from './webgl-network.js';

export { PROJECT_PLATFORMS } from './enums.js';
export * from './project-requirements.js';

export * from './voting.js';

export * from './connection-profiles.js';
export * from './connection-draft.js';
export * from './build-review.js';

export * from './publication.js';

export * from "./awards.js";

export * from './video-retry.js';
export * from './video-playback.js';
