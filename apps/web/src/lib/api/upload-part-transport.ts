import Uppy from '@uppy/core';
import XHRUpload from '@uppy/xhr-upload';
import { retryAfterMs, wait } from './upload-retry';
import type { DirectAssetUploadPartUrlsResponse } from '../../contracts';

type PartMeta = { partNumber: number };
type Receipt = { etag: string | null };
export type SignedPart = DirectAssetUploadPartUrlsResponse['parts'][number] & { body: Blob };
export type PartFailure = { status: number; retryAt?: number };
export interface PartTransfer {
	signal?: AbortSignal;
	progress(partNumber: number, uploaded: number): void;
	confirm(partNumber: number, etag: string): void;
}

/**
 * Each missing part is an independent signed PUT in Uppy's bounded queue.
 * A successful PUT is a receipt. Only the API can finish a session.
 */
export async function uploadPartBatch(parts: SignedPart[], transfer: PartTransfer): Promise<Map<number, PartFailure>> {
	const { signal, progress, confirm } = transfer;
	signal?.throwIfAborted();
	if (import.meta.env.VITE_MOCK === 'true') {
		const { mockFetch } = await import('./mock/transport');
		const { mockPartBatch } = await import('./mock/part-batch');
		return mockPartBatch(mockFetch, parts, transfer);
	}

	const signed = new Map(parts.map(part => [part.partNumber, part]));
	const failed = new Map<number, PartFailure>();
	let retryAt = 0;
	const uppy = new Uppy<PartMeta, Receipt>({
		// Avoid printing storage URLs from XHR errors.
		logger: { debug() {}, warn() {}, error() {} },
	});
	const cancel = () => uppy.cancelAll();
	try {
		uppy.use(XHRUpload<PartMeta, Receipt>, {
			method: 'PUT',
			formData: false,
			limit: 2,
			withCredentials: false,
			// The session chooses whether a retry needs a fresh signature.
			shouldRetry: () => false,
			endpoint: async file => {
				// A throttle also applies to parts still waiting for a queue slot.
				while (retryAt > Date.now()) await wait(retryAt - Date.now(), signal);
				if (Array.isArray(file)) throw new Error('Each upload part requires its own URL');
				return signed.get(file.meta.partNumber)!.url;
			},
			headers: file => signed.get(file.meta.partNumber)!.requiredHeaders,
			getResponseData: xhr => ({ etag: xhr.getResponseHeader('etag') }),
		});
		for (const { partNumber, body } of parts) {
			uppy.addFile({ name: 'part-' + partNumber, data: body, meta: { partNumber } });
		}
		let missingReceipt = false;
		uppy.on('upload-progress', (file, event) => {
			if (file && !signal?.aborted) progress(file.meta.partNumber, event.bytesUploaded);
		});
		uppy.on('upload-success', (file, response) => {
			if (!file || signal?.aborted) return;
			if (!response.body?.etag) { missingReceipt = true; return; }
			confirm(file.meta.partNumber, response.body.etag);
		});
		uppy.on('upload-stalled', (_error, files) => {
			// XHRUpload reports a stalled transfer without terminating the request.
			for (const file of files) {
				if (signal?.aborted || !uppy.getFile(file.id)) continue;
				failed.set(file.meta.partNumber, { status: 0 });
				progress(file.meta.partNumber, 0);
				uppy.removeFile(file.id);
			}
		});
		uppy.on('upload-error', (file, error, response) => {
			if (!file || signal?.aborted) return;
			const xhr = 'request' in error ? error.request as XMLHttpRequest | undefined : undefined;
			const status = response?.status ?? xhr?.status ?? 0;
			if (status === 429) {
				retryAt = Math.max(retryAt, Date.now() + retryAfterMs(xhr?.getResponseHeader('retry-after') ?? null, 1_000));
				failed.set(file.meta.partNumber, { status, retryAt });
			} else {
				failed.set(file.meta.partNumber, { status });
			}
			progress(file.meta.partNumber, 0);
		});
		signal?.addEventListener('abort', cancel, { once: true });
		await uppy.upload();
		signal?.throwIfAborted();
		if (missingReceipt) throw new Error('Direct UploadPart response omitted ETag');
		return failed;
	} finally {
		signal?.removeEventListener('abort', cancel);
		uppy.destroy();
	}
}
