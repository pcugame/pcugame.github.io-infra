import { z } from 'zod';

export type UploadKind = 'GAME' | 'WEBGL';

const KindSchema = z.enum(['GAME', 'WEBGL', 'VIDEO', 'IMAGE', 'POSTER', 'DOCUMENT', 'ATTACHMENT']);
const OwnerSchema = z.discriminatedUnion('type', [
	z.object({ type: z.literal('PROJECT'), id: z.number().int().positive() }).strict(),
	z.object({ type: z.literal('EXHIBITION'), id: z.number().int().positive() }).strict(),
]);
export type DirectAssetUploadKind = z.infer<typeof KindSchema>;
export type DirectAssetUploadOwner = z.infer<typeof OwnerSchema>;

/** Direct multipart source proof, verified by the processing worker. */
const SourceIdentitySchema = z.object({
	sourceIdentityAlgorithm: z.literal('SHA256_BLOCK_MANIFEST_V1'),
	sourceIdentity: z.string().regex(/^[a-f0-9]{64}$/),
	sourceIdentityBlockSizeBytes: z.literal(1_048_576),
	sourceIdentityBlockDigests: z.array(z.string().regex(/^[a-f0-9]{64}$/)),
});
export type DirectUploadSourceIdentity = z.infer<typeof SourceIdentitySchema>;

/** Persist the ID before POST. Reuse it only to recover that same submission. */
export const DirectAssetUploadCreateRequestSchema = SourceIdentitySchema.extend({
	owner: OwnerSchema,
	kind: KindSchema,
	clientUploadId: z.string().uuid(),
	voteId: z.string().uuid().optional(),
	expectedPosterAssetId: z.number().int().positive().nullable().optional(),
	originalName: z.string().min(1).max(255),
	totalBytes: z.number().int().positive(),
	/** Advisory only. The worker identifies content from decoded bytes. */
	declaredMimeType: z.string().max(255).optional(),
	submissionItem: z.object({
		id: z.string().uuid(),
		clientToken: z.string().regex(/^[A-Za-z0-9_-]{32,128}$/),
	}).strict().optional(),
}).strict();
export type DirectAssetUploadCreateRequest = z.infer<typeof DirectAssetUploadCreateRequestSchema>;

const PartSchema = z.object({
	partNumber: z.number().int().positive(),
	etag: z.string().min(1),
	sizeBytes: z.number().int().positive(),
}).strict();
export type DirectAssetUploadPart = z.infer<typeof PartSchema>;

/**
 * Control-plane bound, not an upload concurrency setting.  Clients may choose
 * a smaller batch to keep browser hashing memory bounded.
 */
export const DIRECT_UPLOAD_PART_CAPABILITY_BATCH_MAX = 32;

/** Browser batches at most 8 * 16 MiB (128 MiB) of pending checksums at once. */
export const DIRECT_UPLOAD_BROWSER_PART_BATCH_SIZE = 8;

export const DirectAssetUploadPartUrlsRequestSchema = z.object({
	generation: z.number().int().positive(),
	parts: z.array(z.object({
		partNumber: z.number().int().positive(),
		/** Base64 SHA-256 of precisely the body sent to UploadPart. */
		checksumSha256: z.string().regex(/^[A-Za-z0-9+/]{43}=$/),
	}).strict()).min(1).max(DIRECT_UPLOAD_PART_CAPABILITY_BATCH_MAX),
}).strict();
export type DirectAssetUploadPartUrlsRequest = z.infer<typeof DirectAssetUploadPartUrlsRequestSchema>;

export const DirectAssetUploadPartUrlsResponseSchema = z.object({
	generation: z.number().int().positive(),
	expiresAt: z.string(),
	parts: z.array(z.object({
		partNumber: z.number().int().positive(),
		url: z.string().url(),
		requiredHeaders: z.record(z.string(), z.string()),
	})),
});
export type DirectAssetUploadPartUrlsResponse = z.infer<typeof DirectAssetUploadPartUrlsResponseSchema>;

export const DirectAssetUploadCompleteRequestSchema = z.object({
	generation: z.number().int().positive(),
	parts: z.array(PartSchema),
}).strict();
export type DirectAssetUploadCompleteRequest = z.infer<typeof DirectAssetUploadCompleteRequestSchema>;

export const DirectAssetUploadCompletionResponseSchema = z.object({
	status: z.enum(['VERIFYING', 'AWAITING_REVIEW', 'READY']),
	sessionId: z.string(),
	generation: z.number().int().positive(),
	sizeBytes: z.number().int().positive(),
});
export type DirectAssetUploadCompletionResponse = z.infer<typeof DirectAssetUploadCompletionResponseSchema>;

/** Durable create observation; state must be checked before using the session. */
export const DirectAssetUploadCreationSchema = z.object({
	clientUploadId: z.string().uuid().optional(),
	sessionId: z.string(),
	owner: OwnerSchema,
	kind: KindSchema,
	state: z.enum(['ALLOCATING', 'UPLOADING', 'COMPLETING', 'VERIFYING', 'AWAITING_REVIEW', 'READY', 'REJECTED', 'CANCELLED', 'EXPIRED']),
	generation: z.number().int().positive(),
	partSizeBytes: z.number().int().positive(),
	totalParts: z.number().int().positive(),
	expiresAt: z.string(),
	sourceIdentityAlgorithm: z.literal('SHA256_BLOCK_MANIFEST_V1'),
	sourceIdentity: z.string().regex(/^[a-f0-9]{64}$/),
	sourceIdentityBlockSizeBytes: z.literal(1048576),
});
export type DirectAssetUploadCreation = z.infer<typeof DirectAssetUploadCreationSchema>;

export const DirectAssetUploadStatusSchema = DirectAssetUploadCreationSchema
	.omit({ clientUploadId: true, sourceIdentityBlockSizeBytes: true })
	.extend({
		projectId: z.number().int().positive().optional(),
		exhibitionId: z.number().int().positive().optional(),
		originalName: z.string(),
		review: z.object({
			id: z.string().uuid(),
			decision: z.enum(['PENDING', 'APPROVED', 'REJECTED', 'CANCELLED']),
			reason: z.string().nullable(),
		}).optional(),
		totalBytes: z.number().int().positive(),
		parts: z.array(PartSchema),
	});
export type DirectAssetUploadStatus = z.infer<typeof DirectAssetUploadStatusSchema>;

/** NOT_OBSERVED is a point-in-time absence, never proof that a POST failed.
 * Transport/lookup errors carry no operation outcome. Retry POST with the same ID and body.
 */
export const DirectAssetUploadCreationLookupSchema = z.discriminatedUnion('status', [
	z.object({ status: z.literal('NOT_OBSERVED'), clientUploadId: z.string().uuid() }),
	z.object({ status: z.literal('OBSERVED'), session: DirectAssetUploadCreationSchema }),
]);
export type DirectAssetUploadCreationLookup = z.infer<typeof DirectAssetUploadCreationLookupSchema>;
