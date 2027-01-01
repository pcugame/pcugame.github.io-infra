import { AwardSchema } from './awards.js';
import { VIDEO_PLAYBACK_QUALITIES } from './video-playback.js';
import { PublicationStatusSchema, PublicationReadinessSchema } from './publication.js';
import { WebglDisplayDimensionSchema, WebglDisplayKindSchema, WebglDisplayModeSchema } from './webgl-display.js';
import { VisibilitySchema } from './schemas.js';
import { z } from 'zod';
import { PlatformSchema, HardwareRequirementsSchema } from './project-requirements.js';
import { ExternalLinksSchema } from './external-links.js';
import {
	AssetKindSchema,
	ProjectStatusSchema,
	UserRoleSchema,
} from './schemas.js';
import type { ResponsiveImage } from './responsive-image.js';

export type JsonValue =
	| string
	| number
	| boolean
	| null
	| JsonValue[]
	| { [key: string]: JsonValue };

export const JsonValueSchema: z.ZodType<JsonValue> = z.lazy(() =>
	z.union([
		z.string(),
		z.number().finite(),
		z.boolean(),
		z.null(),
		z.array(JsonValueSchema),
		z.record(z.string(), JsonValueSchema),
	]),
);

export const ApiErrorCodeSchema = z.enum([
	'ERROR',
	'VALIDATION_ERROR',
	'UNAUTHORIZED',
	'EMAIL_DOMAIN_NOT_ALLOWED',
	'GOOGLE_API_UNAVAILABLE',
	'FORBIDDEN',
	'NOT_FOUND',
	'CONFLICT',
	'PAYLOAD_TOO_LARGE',
	'UNSUPPORTED_MEDIA_TYPE',
	'RATE_LIMITED',
	'IP_BANNED',
	'BANNED_IP_CACHE_UNAVAILABLE',
	'TOO_MANY_UPLOADS',
	'USER_SUBMIT_FORBIDDEN_FIELD',
	'INVALID_FILENAME',
	'DRAINING',
	'INTERNAL_ERROR',
	'SIZE_MISMATCH',
	'IDEMPOTENCY_CONFLICT',
	'OPERATION_IN_PROGRESS',
	'POSTER_PRECONDITION_FAILED',
]);

/**
 * Every JSON error emitted by the API uses this envelope. `statusCode` is
 * optional because @fastify/rate-limit includes it in its established 429
 * payload while application errors do not.
 */
export const ApiErrorResponseSchema = z.object({
	statusCode: z.number().int().min(100).max(599).optional(),
	ok: z.literal(false),
	error: z.object({
		code: ApiErrorCodeSchema,
		message: z.string(),
		details: JsonValueSchema.optional(),
	}).strict(),
}).strict();

export function apiSuccessSchema<TSchema extends z.ZodType>(data: TSchema) {
	return z.object({
		ok: z.literal(true),
		data,
	}).strict();
}

const PositiveIntegerSchema = z.number().int().positive().max(Number.MAX_SAFE_INTEGER);
const NonNegativeIntegerSchema = z.number().int().min(0).max(Number.MAX_SAFE_INTEGER);
const NonZeroIntegerSchema = z.number()
	.int()
	.min(Number.MIN_SAFE_INTEGER)
	.max(Number.MAX_SAFE_INTEGER)
	.refine((value) => value !== 0, 'Expected a non-zero integer');
const YearSchema = z.number().int().min(1000).max(9999);
const IsoDateTimeSchema = z.string().datetime({ offset: true });
const UrlSchema = z.string().url();
// Imports historically accept an opaque GitHub/link string. Narrowing this to
// URL syntax would turn already-valid stored records into HTTP 500 responses.
const StoredProjectLinkSchema = z.string().min(1).max(500);
const AssetPlaybackStatusSchema = z.enum(['PENDING', 'READY', 'FAILED']);

export const ResponsiveImageSchema: z.ZodType<ResponsiveImage> = z.object({
	isTemporaryPoster: z.literal(true).optional(),
	original: z.object({
		url: UrlSchema,
		width: PositiveIntegerSchema.optional(),
		height: PositiveIntegerSchema.optional(),
	}).strict(),
	renditions: z.array(z.object({
		profile: z.enum(['CARD_480', 'DISPLAY_960']),
		url: UrlSchema,
		width: PositiveIntegerSchema,
		height: PositiveIntegerSchema,
	}).strict()),
}).strict();

export const AuthUserSchema = z.object({
	id: PositiveIntegerSchema,
	email: z.string().min(1),
	name: z.string(),
	role: UserRoleSchema,
	studentId: z.string().optional(),
}).strict();

export const GoogleAuthResponseSchema = z.object({
	user: AuthUserSchema,
}).strict();

export const LogoutResponseSchema = z.object({
	message: z.string(),
}).strict();

export const MeResponseSchema = z.discriminatedUnion('authenticated', [
	z.object({ authenticated: z.literal(false) }).strict(),
	z.object({
		authenticated: z.literal(true),
		user: AuthUserSchema,
	}).strict(),
]);

export const PublicYearItemSchema = z.object({
	visibility: VisibilitySchema,
	id: PositiveIntegerSchema,
	year: YearSchema,
	title: z.string().optional(),
	projectCount: NonNegativeIntegerSchema,
	poster: ResponsiveImageSchema.optional(),
}).strict();

export const PublicYearListResponseSchema = z.object({
	items: z.array(PublicYearItemSchema),
}).strict();

export const PublicProjectCardSchema = z.object({
 awards: z.array(AwardSchema).default([]),
	canChangeVisibility: z.boolean(),
	exhibitionVisibility: VisibilitySchema,
	visibility: VisibilitySchema,
	id: PositiveIntegerSchema,
	slug: z.string().min(1),
	title: z.string(),
	summary: z.string().optional(),
	poster: ResponsiveImageSchema.optional(),
	members: z.array(z.object({
		name: z.string(),
		studentId: z.string(),
	}).strict()),
	exhibitionId: PositiveIntegerSchema.optional(),
	exhibitionTitle: z.string().optional(),
}).strict();

export const PublicExhibitionSchema = z.object({
	visibility: VisibilitySchema,
	id: PositiveIntegerSchema,
	title: z.string(),
}).strict();

export const PublicYearProjectsResponseSchema = z.object({
	year: YearSchema,
	exhibitions: z.array(PublicExhibitionSchema),
	items: z.array(PublicProjectCardSchema),
	empty: z.boolean(),
}).strict();

export const PublicExhibitionProjectsResponseSchema = z.object({
	exhibition: z.object({
		visibility: VisibilitySchema,
		id: PositiveIntegerSchema,
		year: YearSchema,
		title: z.string(),
	}).strict(),
	items: z.array(PublicProjectCardSchema),
	empty: z.boolean(),
}).strict();

export const VideoPlaybackSchema = z.object({
 profile: z.enum(['native', 'cap60', 'cap30']), quality: z.enum(VIDEO_PLAYBACK_QUALITIES).optional(), url: UrlSchema, mimeType: z.string().min(1),
 frameRate: z.number().finite().nonnegative(), width: PositiveIntegerSchema, height: PositiveIntegerSchema,
 status: z.literal('READY'),
}).strict();
export const ProjectVideoSchema = z.object({
 playbacks: z.array(VideoPlaybackSchema).optional(),
 playbackJob: z.object({ id: z.string(), status: z.enum(['PENDING', 'RUNNING', 'READY', 'FAILED']), error: z.string().optional() }).strict().optional(),
	assetId: PositiveIntegerSchema,
	sortOrder: z.number().int().min(0).max(4).nullable(),
	role: z.enum(['MAIN', 'ADDITIONAL']),
	url: UrlSchema.optional(),
	mimeType: z.string().min(1),
	originalDownloadUrl: UrlSchema.optional(),
	playbackStatus: AssetPlaybackStatusSchema.optional(),
	playbackError: z.string().optional(),
}).strict()
	.refine((video) => video.url !== undefined || video.originalDownloadUrl !== undefined, {
		message: 'Video must expose playback or original download capability',
	})
	.refine((video) => video.playbackStatus !== 'READY' || video.url !== undefined, {
		message: 'READY playback requires a playback URL',
		path: ['url'],
	});

export const PublicProjectImageSchema = z.object({
	id: PositiveIntegerSchema,
	kind: z.enum(['IMAGE', 'POSTER']),
	image: ResponsiveImageSchema,
}).strict();

export const PublicProjectMemberSchema = z.object({
	id: PositiveIntegerSchema,
	name: z.string(),
	studentId: z.string(),
}).strict();

export const ProjectAttachmentSchema = z.object({
	assetId: PositiveIntegerSchema,
	kind: z.enum(['DOCUMENT', 'ATTACHMENT']),
	originalName: z.string().min(1),
	mimeType: z.string().min(1),
	sizeBytes: NonNegativeIntegerSchema,
	downloadUrl: UrlSchema,
}).strict();

/** Optional capability fields preserve web-first deployment compatibility. */
export const PublicUploadConfigSchema = z.object({
	buildPackageReviewEnabled: z.boolean().optional(),
	materialMaxCount: PositiveIntegerSchema.optional(),
	materialMaxBytes: PositiveIntegerSchema.optional(),
}).strict();

export const PublicProjectDetailResponseSchema = z.object({
 awards: z.array(AwardSchema).default([]),
	canChangeVisibility: z.boolean(),
	exhibitionVisibility: VisibilitySchema,
	visibility: VisibilitySchema,
	id: PositiveIntegerSchema,
	year: YearSchema,
	slug: z.string().min(1),
	title: z.string(),
	summary: z.string().optional(),
	description: z.string().optional(),
	githubUrl: StoredProjectLinkSchema.optional(),
	externalLinks: ExternalLinksSchema.optional(),
	platforms: z.array(PlatformSchema),
	hardwareRequirements: HardwareRequirementsSchema.default(''),
	isIncomplete: z.boolean(),
	video: ProjectVideoSchema.nullable(),
	videos: z.array(ProjectVideoSchema),
	members: z.array(PublicProjectMemberSchema),
	images: z.array(PublicProjectImageSchema),
	attachments: z.array(ProjectAttachmentSchema).default([]),
	poster: ResponsiveImageSchema.optional(),
	gameDownloadUrl: UrlSchema.optional(),
	webglDisplayKind: WebglDisplayKindSchema.optional(),
	webglDisplayWidth: WebglDisplayDimensionSchema.nullable().optional(),
	webglDisplayHeight: WebglDisplayDimensionSchema.nullable().optional(),
	webglUrl: UrlSchema.optional(),
	webglPlayUrl: UrlSchema.optional(),
	status: ProjectStatusSchema,
}).strict();

export const AdminExhibitionItemSchema = z.object({
	visibility: VisibilitySchema,
	id: PositiveIntegerSchema,
	year: YearSchema,
	title: z.string().optional(),
	isModificationEnabled: z.boolean().optional(),
	isUploadEnabled: z.boolean(),
	sortOrder: NonNegativeIntegerSchema,
	projectCount: NonNegativeIntegerSchema,
	poster: ResponsiveImageSchema.optional(),
	posterOriginalName: z.string().optional(),
	posterSize: NonNegativeIntegerSchema.optional(),
}).strict();

export const AdminExhibitionListResponseSchema = z.object({
	items: z.array(AdminExhibitionItemSchema),
}).strict();

export const CreateExhibitionResponseSchema = z.object({
	visibility: VisibilitySchema,
	id: PositiveIntegerSchema,
	year: YearSchema,
}).strict();

const RequiredAssetStatusSchema = z.object({ ready: z.boolean(), processing: z.boolean(), failed: z.boolean().optional() }).strict();
export const ProjectRequiredAssetsSchema = z.object({
	nativeBuild: RequiredAssetStatusSchema,
	webBuild: RequiredAssetStatusSchema,
	video: RequiredAssetStatusSchema,
	poster: RequiredAssetStatusSchema,
	readyCount: z.number().int().min(0).max(4),
	totalCount: z.literal(4),
	complete: z.boolean(),
}).strict();

export const AdminProjectItemSchema = z.object({
 awards: z.array(AwardSchema).default([]),
 publicationRequested: z.boolean().optional(),
 publicationError: z.string().optional(),
 publicationStatus: PublicationStatusSchema.optional(),
 version: z.number().int().optional(),
 publicationReadiness: PublicationReadinessSchema.optional(),
	requiredAssets: ProjectRequiredAssetsSchema.optional(),
	canChangeVisibility: z.boolean(),
	exhibitionVisibility: VisibilitySchema,
	visibility: VisibilitySchema,
	isModificationEnabled: z.boolean().optional(),
	canEdit: z.boolean().optional(),
	canDelete: z.boolean().optional(),
	canRequestChange: z.boolean().optional(),
	id: PositiveIntegerSchema,
	title: z.string(),
	slug: z.string().min(1),
	year: YearSchema,
	isIncomplete: z.boolean(),
	status: ProjectStatusSchema,
	createdByUserName: z.string().optional(),
	memberNames: z.array(z.string()),
	memberStudentIds: z.array(z.string()),
	updatedAt: IsoDateTimeSchema,
}).strict();

export const PaginationInfoSchema = z.object({
	page: PositiveIntegerSchema,
	limit: PositiveIntegerSchema,
	totalItems: NonNegativeIntegerSchema,
	totalPages: NonNegativeIntegerSchema,
	hasNextPage: z.boolean(),
	hasPreviousPage: z.boolean(),
}).strict();

export const AdminProjectListResponseSchema = z.object({
	items: z.array(AdminProjectItemSchema),
	pagination: PaginationInfoSchema,
}).strict();

export const AdminProjectDetailSchema = z.object({
 exhibitionId: z.number().int().optional(),
 awards: z.array(AwardSchema).default([]),
 publicationRequested: z.boolean().optional(),
 publicationError: z.string().optional(),
 publicationStatus: PublicationStatusSchema.optional(),
 version: z.number().int().optional(),
 publicationReadiness: PublicationReadinessSchema.optional(),
	requiredAssets: ProjectRequiredAssetsSchema.optional(),
	canChangeVisibility: z.boolean(),
	exhibitionVisibility: VisibilitySchema,
	visibility: VisibilitySchema,
	isModificationEnabled: z.boolean().optional(),
	canEdit: z.boolean().optional(),
	canDelete: z.boolean().optional(),
	canRequestChange: z.boolean().optional(),
	id: PositiveIntegerSchema,
	title: z.string(),
	slug: z.string().min(1),
	year: YearSchema,
	summary: z.string().optional(),
	description: z.string().optional(),
	githubUrl: StoredProjectLinkSchema.optional(),
	externalLinks: ExternalLinksSchema.optional(),
	platforms: z.array(PlatformSchema),
	hardwareRequirements: HardwareRequirementsSchema.default(''),
	isIncomplete: z.boolean(),
	video: ProjectVideoSchema.nullable(),
	videos: z.array(ProjectVideoSchema),
	status: ProjectStatusSchema,
	sortOrder: NonNegativeIntegerSchema,
	posterAssetId: PositiveIntegerSchema.optional(),
	poster: ResponsiveImageSchema.optional(),
	webglDisplayMode: WebglDisplayModeSchema.optional(),
	webglDisplayWidth: WebglDisplayDimensionSchema.nullable().optional(),
	webglDisplayHeight: WebglDisplayDimensionSchema.nullable().optional(),
	webglUrl: UrlSchema.optional(),
	canEditWebglDisplay: z.boolean().optional(),
	canUploadPoster: z.boolean().optional(),
	webglDeployment: z.object({
		id: z.string().uuid(),
		url: UrlSchema,
		createdAt: IsoDateTimeSchema,
	}).strict().optional(),
	members: z.array(z.object({
		id: PositiveIntegerSchema,
		name: z.string(),
		studentId: z.string(),
		sortOrder: NonNegativeIntegerSchema,
		userId: PositiveIntegerSchema.nullable(),
	}).strict()),
	assets: z.array(z.discriminatedUnion('kind', [
		z.object({
			id: PositiveIntegerSchema,
			kind: z.enum(['THUMBNAIL', 'IMAGE', 'POSTER']),
			image: ResponsiveImageSchema,
			originalName: z.string(),
			size: NonNegativeIntegerSchema,
		}).strict(),
		z.object({
			id: PositiveIntegerSchema,
			kind: z.enum(['GAME', 'VIDEO']),
			videoSortOrder: z.number().int().min(0).max(4).nullable().optional(),
			url: UrlSchema,
			originalDownloadUrl: UrlSchema.optional(),
			playbackUrl: UrlSchema.optional(),
			playbackStatus: AssetPlaybackStatusSchema.optional(),
			playbackError: z.string().optional(),
			originalName: z.string(),
			size: NonNegativeIntegerSchema,
		}).strict(),
		z.object({
			id: PositiveIntegerSchema,
			kind: z.enum(['DOCUMENT', 'ATTACHMENT']),
			originalName: z.string(),
			mimeType: z.string().min(1),
			size: NonNegativeIntegerSchema,
			downloadUrl: UrlSchema,
		}).strict(),
	])),
	attachments: z.array(ProjectAttachmentSchema).default([]),
}).strict();

export const SubmitProjectResponseSchema = z.object({
	id: PositiveIntegerSchema,
	slug: z.string().min(1),
	year: YearSchema,
	status: z.literal('DRAFT'),
	submissionId: z.string().uuid(),
	items: z.array(z.object({
		id: z.string().uuid(),
		kind: z.enum(['GAME', 'WEBGL', 'VIDEO', 'IMAGE', 'POSTER', 'DOCUMENT', 'ATTACHMENT']),
		slot: z.string(),
		clientToken: z.string(),
		required: z.literal(true),
		state: z.enum(['EXPECTED', 'UPLOADING', 'VERIFYING', 'READY', 'FAILED', 'CANCELLED']),
		awaitingReview: z.boolean().optional(),
		sessionId: z.string().uuid().optional(),
		generation: PositiveIntegerSchema.optional(),
		failureReason: z.string().optional(),
		playbackState: z.enum(['READY', 'FAILED']).optional(),
		playbackError: z.string().optional(),
	}).strict()),
	adminEditUrl: UrlSchema,
	publicUrl: UrlSchema.optional(),
}).strict();

export const ProjectSubmissionStatusResponseSchema = z.object({
	submissionId: z.string().uuid(),
	projectId: PositiveIntegerSchema,
	projectStatus: ProjectStatusSchema,
	state: z.enum(['PENDING', 'FINALIZING', 'PUBLISHED', 'CANCELLED']),
	publicationState: z.enum(['PENDING', 'PROCESSING', 'COMPLETED', 'FAILED', 'CANCELLED']).optional(),
	publicationError: z.string().optional(),
	items: SubmitProjectResponseSchema.shape.items,
}).strict();

export const ProjectSubmissionAuditResponseSchema = z.object({
	draftProjects: NonNegativeIntegerSchema,
	pendingSubmissions: NonNegativeIntegerSchema,
	finalizingSubmissions: NonNegativeIntegerSchema,
	activePublicationJobs: NonNegativeIntegerSchema,
}).strict();

export const ProjectAssetUploadResponseSchema = z.object({
	assetId: PositiveIntegerSchema,
}).strict();

export const BulkStatusResponseSchema = z.object({
	updated: NonNegativeIntegerSchema,
}).strict();

export const BulkDeleteResponseSchema = z.object({
	deleted: NonNegativeIntegerSchema,
	assetsRemoved: NonNegativeIntegerSchema,
	webglBuildsRemoved: NonNegativeIntegerSchema,
}).strict();

export const SetProjectPosterResponseSchema = z.object({
	posterAssetId: PositiveIntegerSchema,
}).strict();

export const CreatedMemberResponseSchema = z.object({
	id: PositiveIntegerSchema,
}).strict();

export const SiteSettingsDataSchema = z.object({
	maxGameFileMb: PositiveIntegerSchema,
	maxChunkSizeMb: z.number().int().min(5),
}).strict();

export const BannedIpItemSchema = z.object({
	source: z.enum(['AUTO', 'MANUAL', 'LEGACY']),
	active: z.boolean(),
	disabledAt: IsoDateTimeSchema.nullable(),
	id: PositiveIntegerSchema,
	ip: z.string().min(1),
	reason: z.string(),
	createdAt: IsoDateTimeSchema,
}).strict();

export const BannedIpListResponseSchema = z.object({
	items: z.array(BannedIpItemSchema),
}).strict();

export const ImportPreviewExhibitionSchema = z.object({
	year: YearSchema,
	title: z.string(),
	isNew: z.boolean(),
	existingProjectCount: NonNegativeIntegerSchema,
}).strict();

export const ImportPreviewResultSchema = z.object({
	valid: z.boolean(),
	exhibitions: z.array(ImportPreviewExhibitionSchema),
	projectCount: NonNegativeIntegerSchema,
	errors: z.array(z.string()),
}).strict();

export const ImportExecuteResultSchema = z.object({
	exhibitions: z.object({
		created: NonNegativeIntegerSchema,
		existing: NonNegativeIntegerSchema,
	}).strict(),
	projects: z.object({
		created: NonNegativeIntegerSchema,
	}).strict(),
}).strict();

export const ExportProgressFileSchema = z.object({
	// WebGL exports use `-project.id` as their stable synthetic progress key.
	assetId: NonZeroIntegerSchema,
	kind: z.union([AssetKindSchema, z.literal('WEBGL')]),
	originalName: z.string(),
	fileName: z.string(),
	status: z.enum(['pending', 'saving', 'saved', 'skipped', 'failed']),
}).strict();

export const ExportProgressSchema = z.object({
	year: YearSchema.nullable(),
	startedAt: NonNegativeIntegerSchema,
	phase: z.enum(['preparing', 'downloading', 'finishing']),
	totalProjects: NonNegativeIntegerSchema,
	currentProjectIndex: NonNegativeIntegerSchema,
	currentProjectTitle: z.string().nullable(),
	currentProjectFiles: z.array(ExportProgressFileSchema),
	totalFiles: NonNegativeIntegerSchema,
	downloaded: NonNegativeIntegerSchema,
	skipped: NonNegativeIntegerSchema,
	failed: NonNegativeIntegerSchema,
}).strict();

export const ExportStatusResponseSchema = z.object({
	running: z.boolean(),
	progress: ExportProgressSchema.nullable(),
	jobId: z.string().min(1).optional(),
	state: z.enum(['QUEUED', 'RUNNING', 'READY', 'FAILED', 'CANCELLED']).optional(),
	result: z.lazy(() => ExportResultSchema).nullable().optional(),
	error: z.string().min(1).nullable().optional(),
}).strict();

export const ExportResultSchema = z.object({
	projects: NonNegativeIntegerSchema,
	totalFiles: NonNegativeIntegerSchema,
	downloaded: NonNegativeIntegerSchema,
	skipped: NonNegativeIntegerSchema,
	failed: NonNegativeIntegerSchema,
	aborted: z.boolean(),
	paths: z.array(z.string()),
	missingFiles: z.array(z.object({
		projectId: PositiveIntegerSchema,
		projectTitle: z.string(),
		assetId: PositiveIntegerSchema,
		originalName: z.string(),
		path: z.string(),
		reason: z.literal('SOURCE_MISSING'),
	}).strict()).optional(),
}).strict();

export const ExportStartResponseSchema = z.object({
	jobId: z.string().min(1),
	state: z.literal('QUEUED'),
}).strict();
