import type { DirectAssetUploadKind, DirectAssetUploadOwner } from '@pcu/contracts';

// The API starts before Pages switches over. Tabs still running the ccd8f4ba
// client must be able to start or replay an upload using the same client ID.
export const publishedUploadRoutes = [
	['/projects/:id/direct-game-upload-sessions', 'PROJECT', 'GAME'],
	['/projects/:id/direct-webgl-upload-sessions', 'PROJECT', 'WEBGL'],
	['/projects/:id/direct-video-upload-sessions', 'PROJECT', 'VIDEO'],
	['/projects/:id/direct-document-upload-sessions', 'PROJECT', 'DOCUMENT'],
	['/projects/:id/direct-attachment-upload-sessions', 'PROJECT', 'ATTACHMENT'],
	['/projects/:id/direct-image-upload-sessions', 'PROJECT', 'IMAGE'],
	['/projects/:id/direct-poster-upload-sessions', 'PROJECT', 'POSTER'],
	['/exhibitions/:id/direct-image-upload-sessions', 'EXHIBITION', 'IMAGE'],
	['/exhibitions/:id/direct-poster-upload-sessions', 'EXHIBITION', 'POSTER'],
] as const satisfies ReadonlyArray<readonly [string, DirectAssetUploadOwner['type'], DirectAssetUploadKind]>;
