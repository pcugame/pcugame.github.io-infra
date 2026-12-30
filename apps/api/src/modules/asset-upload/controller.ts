import type { FastifyPluginAsync } from 'fastify';
import type {
	DirectAssetUploadCreateRequest,
	DirectAssetUploadPartUrlsRequest,
	DirectAssetUploadCompleteRequest,
} from '@pcu/contracts';
import { publishedUploadRoutes } from '../../shared/published-upload-routes.js';
import { sendCreated, sendOk } from '../../shared/http.js';
import { AppError } from '../../shared/errors.js';
import { requireLogin } from '../../plugins/auth.js';
import type { createAssetUploadService } from './service.js';

type Service = ReturnType<typeof createAssetUploadService>;

/**
 * registerRouteSchemas validates these JSON bodies against the shared contracts
 * before the handler runs. File bytes go directly to object storage.
 */
export function createAssetUploadController(deps: { service: Service }): FastifyPluginAsync {
	return async function assetUploadController(app) {
		for (const [url, type, kind] of publishedUploadRoutes) {
			app.post<{ Params: { id: string }; Body: Omit<DirectAssetUploadCreateRequest, 'owner' | 'kind'> }>(
				url, { preHandler: requireLogin }, async (request, reply) => {
					const owner = { type, id: Number(request.params.id) };
					sendCreated(reply, await deps.service.createSession(request.currentUser!, { ...request.body, owner, kind }));
				},
			);
		}
		app.post<{ Body: DirectAssetUploadCreateRequest }>('/direct-asset-upload-sessions', { preHandler: requireLogin }, async (request, reply) => {
			sendCreated(reply, await deps.service.createSession(request.currentUser!, request.body));
		});
		app.get<{ Params: { clientUploadId: string } }>('/direct-asset-upload-creations/:clientUploadId', { preHandler: requireLogin }, async (request, reply) => {
			sendOk(reply, await deps.service.creationStatus(request.currentUser!, request.params.clientUploadId));
		});
		app.post<{ Params: { sessionId: string }; Body: DirectAssetUploadPartUrlsRequest }>('/direct-asset-upload-sessions/:sessionId/part-urls', { preHandler: requireLogin }, async (request, reply) => {
			sendOk(reply, await deps.service.signParts(request.currentUser!, request.params.sessionId, request.body));
		});
		app.get<{ Params: { sessionId: string } }>('/direct-asset-upload-sessions/:sessionId', { preHandler: requireLogin }, async (request, reply) => {
			sendOk(reply, await deps.service.status(request.currentUser!, request.params.sessionId));
		});
		app.post<{ Params: { sessionId: string }; Body: DirectAssetUploadCompleteRequest }>('/direct-asset-upload-sessions/:sessionId/complete', { preHandler: requireLogin }, async (request, reply) => {
			sendOk(reply, await deps.service.complete(request.currentUser!, request.params.sessionId, request.body));
		});
		app.delete<{ Params: { sessionId: string } }>('/direct-asset-upload-sessions/:sessionId', { preHandler: requireLogin }, async (request, reply) => {
			await deps.service.cancel(request.currentUser!, request.params.sessionId);
			reply.status(204).send();
		});
	};
}

/**
 * Tests and offline composition use an injected application persistence port
 * instead of Prisma. Keep the production route surface intact there, but fail
 * closed rather than constructing a fake multipart repository or accepting
 * byte traffic. Real production always receives the controller above.
 */
export function createUnavailableAssetUploadController(): FastifyPluginAsync {
	return async function unavailableAssetUploadController(app) {
		const unavailable = async () => {
			throw new AppError(503, 'Canonical direct upload persistence is unavailable', 'INTERNAL_ERROR');
		};
		for (const [url] of publishedUploadRoutes) app.post(url, { preHandler: requireLogin }, unavailable);
		app.post('/direct-asset-upload-sessions', { preHandler: requireLogin }, unavailable);
		app.post('/direct-asset-upload-sessions/:sessionId/part-urls', { preHandler: requireLogin }, unavailable);
		app.get('/direct-asset-upload-creations/:clientUploadId', { preHandler: requireLogin }, unavailable);
		app.get('/direct-asset-upload-sessions/:sessionId', { preHandler: requireLogin }, unavailable);
		app.post('/direct-asset-upload-sessions/:sessionId/complete', { preHandler: requireLogin }, unavailable);
		app.delete('/direct-asset-upload-sessions/:sessionId', { preHandler: requireLogin }, unavailable);
	};
}
