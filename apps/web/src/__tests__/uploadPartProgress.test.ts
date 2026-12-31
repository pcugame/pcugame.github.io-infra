/* @vitest-environment jsdom */
import { webcrypto } from 'node:crypto';
import { beforeEach, afterEach, expect, it, vi } from 'vitest';
import { uploadPartBatch } from '../lib/api/upload-part-transport';
import { uploadDirectAssetFile, waitForDirectAssetReady, type DirectAssetUploadProgress } from '../lib/api/game-upload';
import { createFileSourceIdentity } from '../lib/file-identity';

class Xhr {
 static requests: Xhr[] = [];
 upload = { onprogress: null as null | ((event: { loaded: number; total: number; lengthComputable: true }) => void) };
 onload = () => {}; onerror = () => {}; ontimeout = () => {}; onabort = () => {};
 static DONE = 4;
 readyState = 1; withCredentials = false;
 status = 200; responseHeaders = new Headers({ etag: 'etag' });
 headers: Record<string, string> = {}; body?: Blob; url = ''; aborted = false;
 open(method: string, url: string) { expect(method).toBe('PUT'); this.url = url; }
 setRequestHeader(name: string, value: string) { this.headers[name] = value; }
 getResponseHeader(name: string) { return this.responseHeaders.get(name); }
 send(body: Blob) { this.body = body; Xhr.requests.push(this); }
 abort() { this.aborted = true; this.onabort(); }
 progress(loaded: number) { this.upload.onprogress?.({ loaded, total: this.body!.size, lengthComputable: true }); }
 finish() { this.readyState = Xhr.DONE; this.onload(); }
}
const json = (data: unknown) => new Response(JSON.stringify({ ok: true, data }));
beforeEach(() => {
 Xhr.requests = []; vi.stubGlobal('XMLHttpRequest', Xhr); vi.stubGlobal('crypto', webcrypto);
 Object.defineProperty(Blob.prototype, 'arrayBuffer', { configurable: true, value: function(this: Blob) { return new Promise((resolve, reject) => { const reader = new FileReader(); reader.onload = () => resolve(reader.result as ArrayBuffer); reader.onerror = reject; reader.readAsArrayBuffer(this); }); } });
});
afterEach(() => { vi.useRealTimers(); vi.restoreAllMocks(); vi.unstubAllGlobals(); delete (Blob.prototype as Partial<Blob>).arrayBuffer; });

it('uses signed headers, progress, exposed ETag and AbortSignal on storage XHR', async () => {
 const controller = new AbortController(); const progress = vi.fn();
 const part = { partNumber: 1, url: 'https://storage.test/part', requiredHeaders: { 'x-amz-checksum-sha256': 'proof' }, body: new Blob(['1234']) };
 const confirm = vi.fn();
 const response = uploadPartBatch([part], { signal: controller.signal, progress, confirm });
 await vi.waitFor(() => expect(Xhr.requests).toHaveLength(1));
 const xhr = Xhr.requests[0]!;
 expect(xhr.headers).toEqual(part.requiredHeaders);
 expect(xhr.withCredentials).toBe(false);
 expect(xhr.body).toBe(part.body);
 xhr.progress(2); expect(progress).toHaveBeenLastCalledWith(1, 2);
 xhr.finish(); expect((await response).size).toBe(0);
 expect(confirm).toHaveBeenCalledWith(1, 'etag');
 controller.abort(); expect(xhr.aborted).toBe(false);
 const other = new AbortController();
 const cancelled = uploadPartBatch([part, { ...part, partNumber: 2 }, { ...part, partNumber: 3 }], { signal: other.signal, progress, confirm });
 await vi.waitFor(() => expect(Xhr.requests).toHaveLength(3));
 other.abort(); await expect(cancelled).rejects.toMatchObject({ name: 'AbortError' });
 expect(Xhr.requests.slice(1).map(xhr => xhr.aborted)).toEqual([true, true]);
 expect(confirm).toHaveBeenCalledTimes(1);
});

const signedParts = (count: number) => Array.from({ length: count }, (_, index) => ({
 partNumber: index + 1, url: 'https://storage.test/' + (index + 1), requiredHeaders: {}, body: new Blob(['1234']),
}));

it('delays queued PUTs for the full Retry-After interval and does not restart successful parts', async () => {
 vi.useFakeTimers();
 const confirm = vi.fn();
 const batch = uploadPartBatch(signedParts(3), { progress: vi.fn(), confirm });
 await vi.advanceTimersByTimeAsync(0);
 expect(Xhr.requests).toHaveLength(2);
 const first = Xhr.requests[0]!;
 first.status = 429; first.responseHeaders.set('retry-after', '5'); first.finish();
 await vi.advanceTimersByTimeAsync(1);
 Xhr.requests[1]!.finish();
 await vi.advanceTimersByTimeAsync(4998);
 expect(Xhr.requests).toHaveLength(2);
 await vi.advanceTimersByTimeAsync(1);
 expect(Xhr.requests[2]!.url).toBe('https://storage.test/3');
 Xhr.requests[2]!.finish();
 expect([...(await batch).keys()]).toEqual([1]);
 expect(confirm.mock.calls).toEqual([[2, 'etag'], [3, 'etag']]);
});

it('aborts only the stalled part and reports it for a fresh capability', async () => {
 vi.useFakeTimers();
 const progress = vi.fn(); const confirm = vi.fn();
 const batch = uploadPartBatch(signedParts(2), { progress, confirm });
 await vi.advanceTimersByTimeAsync(0);
 Xhr.requests[0]!.progress(1);
 Xhr.requests[1]!.finish();
 await vi.advanceTimersByTimeAsync(30_001);
 expect(Xhr.requests.map(request => request.aborted)).toEqual([true, false]);
 expect(await batch).toEqual(new Map([[1, { status: 0 }]]));
 expect(progress).toHaveBeenLastCalledWith(1, 0);
 expect(confirm.mock.calls).toEqual([[2, 'etag']]);
});

it.each([3, 8, 10])('counts actual bytes for %i bytes, including a short final part and progress before ETag', async size => {
 const file = new File(['x'.repeat(size)], 'game.zip');
 const progress: DirectAssetUploadProgress[] = [];
 const source = await createFileSourceIdentity(file);
 const fetchMock = vi.fn(async (url: string, init?: RequestInit) => {
  if (url.endsWith('/direct-asset-upload-sessions')) return json({ ...JSON.parse(String(init?.body)), owner: { type: 'PROJECT', id: 7 }, kind: 'GAME', sessionId: 's', generation: 1, state: 'UPLOADING', partSizeBytes: 4, totalParts: Math.ceil(size / 4), expiresAt: '2030-01-01T00:00:00.000Z' });
  if (url.endsWith('/part-urls')) return json({ generation: 1, expiresAt: '2030-01-01T00:00:00Z', parts: JSON.parse(String(init?.body)).parts.map((part: { partNumber: number }) => ({ partNumber: part.partNumber, url: `https://storage.test/${part.partNumber}`, requiredHeaders: {} })) });
  return json({ status: 'VERIFYING', sessionId: 's', generation: 1, sizeBytes: size });
 });
 vi.stubGlobal('fetch', fetchMock);
 const upload = uploadDirectAssetFile(7, file, 'GAME', event => progress.push(event));
 let confirmed = 0;
 for (let i = 0; i < Math.ceil(size / 4); i++) {
  await vi.waitFor(() => expect(Xhr.requests.length).toBeGreaterThan(i));
  const xhr = Xhr.requests[i]!;
  xhr.progress(1);
  expect(progress.at(-1)).toMatchObject({ confirmedBytes: confirmed, inFlightBytes: 1, uploadedBytes: confirmed + 1 });
  xhr.progress(xhr.body!.size);
  expect(progress.at(-1)!.percent).toBeLessThan(100);
  xhr.finish(); confirmed += xhr.body!.size;
  await vi.waitFor(() => expect(progress.at(-1)?.confirmedBytes).toBe(confirmed));
 }
 await upload;
 expect(progress.at(-1)).toMatchObject({ phase: 'verifying', confirmedBytes: size, inFlightBytes: 0, percent: 100 });
 expect(progress[0]?.phase).toBe('checking'); expect(source.sourceIdentity).toHaveLength(64);
});

it('restores server-confirmed bytes immediately and never adds a failed attempt twice', async () => {
 const file = new File(['abcdefghij'], 'game.zip'); const source = await createFileSourceIdentity(file);
 const session = { sessionId: 's', generation: 1, owner: { type: 'PROJECT' as const, id: 7 }, kind: 'GAME' as const, partSizeBytes: 4, totalParts: 3, expiresAt: '2030-01-01T00:00:00Z', ...source };
 vi.stubGlobal('fetch', vi.fn(async (url: string, init?: RequestInit) => {
  if (url.endsWith('/s')) return json({ ...session, originalName: file.name, totalBytes: file.size, state: 'UPLOADING', parts: [{ partNumber: 1, etag: 'old', sizeBytes: 4 }] });
  if (url.endsWith('/part-urls')) return json({ generation: 1, expiresAt: '2030-01-01T00:00:00Z', parts: JSON.parse(String(init?.body)).parts.map((part: { partNumber: number }) => ({ partNumber: part.partNumber, url: `https://storage.test/${part.partNumber}`, requiredHeaders: {} })) });
  return json({ status: 'READY', sessionId: 's', generation: 1, sizeBytes: file.size });
 }));
 const progress: DirectAssetUploadProgress[] = [];
 const upload = uploadDirectAssetFile(7, file, 'GAME', event => progress.push(event), { resume: session });
 await vi.waitFor(() => expect(Xhr.requests).toHaveLength(2));
 expect(progress.some(event => event.confirmedBytes === 4 && event.percent === 40)).toBe(true);
 expect(Xhr.requests.map(req => req.url)).toEqual(['https://storage.test/2', 'https://storage.test/3']);
 Xhr.requests[0]!.progress(4); Xhr.requests[1]!.progress(1);
 expect(progress.at(-1)).toMatchObject({ uploadedBytes: 9, inFlightBytes: 5 });
 Xhr.requests[0]!.status = 429; Xhr.requests[0]!.responseHeaders.set('retry-after', '0.001'); Xhr.requests[0]!.finish();
 await vi.waitFor(() => expect(progress.at(-1)).toMatchObject({ uploadedBytes: 5, inFlightBytes: 1 }));
 Xhr.requests[1]!.finish();
 await vi.waitFor(() => expect(Xhr.requests).toHaveLength(3));
 expect(Xhr.requests[2]!.url).toBe('https://storage.test/2');
 expect(progress.at(-1)).toMatchObject({ uploadedBytes: 6, inFlightBytes: 0 });
 Xhr.requests[2]!.progress(2); expect(progress.at(-1)?.uploadedBytes).toBe(8); Xhr.requests[2]!.finish(); await upload;
 expect(progress.at(-1)).toMatchObject({ uploadedBytes: 10, percent: 100 });
});

it('never reports confirmed completion when the successful HTTP response omits ETag', async () => {
 const file = new File(['abc'], 'game.zip'); const source = await createFileSourceIdentity(file);
 const session = { sessionId: 's', generation: 1, owner: { type: 'PROJECT' as const, id: 7 }, kind: 'GAME' as const, partSizeBytes: 4, totalParts: 1, expiresAt: '2030-01-01T00:00:00Z', ...source };
 vi.stubGlobal('fetch', vi.fn(async (url: string) => url.endsWith('/s') ? json({ ...session, originalName: file.name, totalBytes: 3, state: 'UPLOADING', parts: [] }) : json({ generation: 1, expiresAt: '2030-01-01T00:00:00Z', parts: [{ partNumber: 1, url: 'https://storage.test/1', requiredHeaders: {} }] })));
 const progress: DirectAssetUploadProgress[] = [];
 const upload = uploadDirectAssetFile(7, file, 'GAME', event => progress.push(event), { resume: session });
 const failed = expect(upload).rejects.toThrow('ETag');
 await vi.waitFor(() => expect(Xhr.requests).toHaveLength(1));
 Xhr.requests[0]!.progress(3); Xhr.requests[0]!.responseHeaders.delete('etag'); Xhr.requests[0]!.finish();
 await failed; expect(progress.every(event => event.percent < 100)).toBe(true);
});

it('rejects a status belonging to another session without polling it again', async () => {
 const file = new File(['abc'], 'game.zip');
 const source = await createFileSourceIdentity(file);
 const fetcher = vi.fn(async () => json({
  sessionId: 'another', generation: 1, owner: { type: 'PROJECT', id: 7 }, kind: 'GAME', state: 'READY',
  partSizeBytes: 4, totalParts: 1, expiresAt: '2030-01-01T00:00:00Z', ...source, originalName: file.name, totalBytes: file.size, parts: [],
 }));
 vi.stubGlobal('fetch', fetcher);
 await expect(waitForDirectAssetReady('current')).rejects.toThrow('현재 업로드와 일치하지 않습니다');
 expect(fetcher).toHaveBeenCalledOnce();
});

it.each([{ sessionId: 'another' }, { generation: 2 }, { sizeBytes: 2 }])('rejects mismatched completion %j after a full resume', async mismatch => {
 const file = new File(['abc'], 'game.zip');
 const session = {
  sessionId: 's', generation: 1, owner: { type: 'PROJECT' as const, id: 7 }, kind: 'GAME' as const, partSizeBytes: 4,
  totalParts: 1, expiresAt: '2030-01-01T00:00:00Z', ...await createFileSourceIdentity(file),
 };
 vi.stubGlobal('fetch', vi.fn(async (url: string) => url.endsWith('/s')
  ? json({ ...session, originalName: file.name, totalBytes: 3, state: 'UPLOADING', parts: [{ partNumber: 1, sizeBytes: 3, etag: 'saved' }] })
  : json({ status: 'READY', generation: 1, sessionId: 's', sizeBytes: 3, ...mismatch })));
 const progress: DirectAssetUploadProgress[] = [];
 await expect(uploadDirectAssetFile(7, file, 'GAME', event => progress.push(event), { resume: session })).rejects.toThrow('현재 업로드와 일치하지 않습니다');
 expect(progress.at(-1)?.phase).toBe('completing');
 expect(Xhr.requests).toHaveLength(0);
});
