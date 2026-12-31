export function retryAfterMs(value: string | null, fallbackMs: number): number {
	if (!value) return fallbackMs;
	const seconds = Number(value);
	if (Number.isFinite(seconds) && seconds >= 0) return Math.max(1, Math.ceil(seconds * 1_000));
	const timestamp = Date.parse(value);
	return Number.isFinite(timestamp) ? Math.max(1, timestamp - Date.now()) : fallbackMs;
}

export function wait(delayMs: number, signal?: AbortSignal | null): Promise<void> {
	if (signal?.aborted) return Promise.reject(signal.reason ?? new DOMException('Aborted', 'AbortError'));
	return new Promise((resolve, reject) => {
		const finish = () => {
			signal?.removeEventListener('abort', abort);
			resolve();
		};
		const abort = () => {
			window.clearTimeout(timer);
			reject(signal?.reason ?? new DOMException('Aborted', 'AbortError'));
		};
		const timer = window.setTimeout(finish, delayMs);
		signal?.addEventListener('abort', abort, { once: true });
	});
}
