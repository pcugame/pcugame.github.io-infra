import { retryAfterMs, wait } from '../upload-retry';
import type { PartFailure, PartTransfer, SignedPart } from '../upload-part-transport';

/** In-memory Garage for development and the fetch-based HTTP fixtures. */
export async function mockPartBatch(
	send: (url: string, init: RequestInit) => Promise<Response>,
	parts: SignedPart[],
	{ signal, progress, confirm }: PartTransfer,
): Promise<Map<number, PartFailure>> {
	const failed = new Map<number, PartFailure>();
	for (const { partNumber, url, requiredHeaders, body } of parts) {
		signal?.throwIfAborted();
		const response = await send(url, { method: 'PUT', headers: requiredHeaders, body, signal }).catch(() => null);
		signal?.throwIfAborted();
		if (!response?.ok) {
			if (response?.status === 429) {
				const delay = retryAfterMs(response.headers.get('retry-after'), 1_000);
				failed.set(partNumber, { status: 429, retryAt: Date.now() + delay });
				await wait(delay, signal);
			} else failed.set(partNumber, { status: response?.status ?? 0 });
			continue;
		}
		progress(partNumber, body.size);
		const etag = response.headers.get('etag');
		if (!etag) throw new Error('Direct UploadPart response omitted ETag');
		confirm(partNumber, etag);
	}
	return failed;
}
