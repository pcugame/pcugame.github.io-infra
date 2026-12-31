/* @vitest-environment jsdom */
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { BuildReview } from '@pcu/contracts';
import { BuildReviewPanel } from '../features/admin/build-reviews/BuildReviewPanel';
import { api } from '../lib/api/client';

vi.mock('../features/auth', () => ({ useMe: () => ({ user: { id: 23, role: 'OPERATOR' } }) }));

const review: BuildReview = {
	id: 'review-1',
	sessionId: 'upload-1',
	projectId: 7,
	generation: 1,
	sourceIdentity: 'a'.repeat(64),
	validatorVersion: 'build-package-v1',
	kind: 'WEBGL',
	originalName: 'game.zip',
	totalBytes: 1024,
	decision: 'PENDING',
	version: 1,
	decidedBy: null,
	reason: null,
	entryPath: null,
	createdAt: '2026-10-16T00:00:00Z',
	decidedAt: null,
	inspection: {
		version: 'build-package-v1',
		outcome: 'REVIEW',
		engines: [],
		evidence: [],
		reasons: ['ambiguous-web-entry'],
		entryCandidates: ['a.html', 'b.html'],
		entryPath: null,
		files: [{ path: '<script>alert(1)</script>.html', bytes: 10 }],
	},
};
let client: QueryClient;
afterEach(() => {
	cleanup();
	client?.clear();
	vi.restoreAllMocks();
});
function mount() {
	client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
	render(
		<QueryClientProvider client={client}>
			<BuildReviewPanel projectId={7} />
		</QueryClientProvider>,
	);
}
describe('common build review panel', () => {
	it('requires a reason and analyzed entry, submits the displayed version and never executes uploaded HTML', async () => {
		vi.spyOn(api, 'get').mockImplementation(async (path) => (path.endsWith('/review-1') ? review : [review]));
		const post = vi.spyOn(api, 'post').mockResolvedValue({});
		mount();
		fireEvent.click(await screen.findByText(/game.zip/));
		expect(document.querySelector('iframe,script')).toBeNull();
		const approve = (await screen.findByRole('button', { name: '허용' })) as HTMLButtonElement;
		expect(approve.disabled).toBe(true);
		fireEvent.change(await screen.findByLabelText('검토 사유'), { target: { value: '실행 진입점 확인' } });
		expect(approve.disabled).toBe(true);
		fireEvent.change(screen.getByLabelText('실행 HTML'), { target: { value: 'b.html' } });
		fireEvent.click(approve);
		await waitFor(() =>
			expect(post).toHaveBeenCalledWith('/api/admin/build-reviews/review-1/decision', {
				decision: 'APPROVED',
				version: 1,
				reason: '실행 진입점 확인',
				entryPath: 'b.html',
			}),
		);
	});
	it('allows rejection without selecting an entry and reports a stale decision', async () => {
		vi.spyOn(api, 'get').mockImplementation(async (path) => (path.endsWith('/review-1') ? review : [review]));
		const post = vi.spyOn(api, 'post').mockRejectedValue(new Error('Review version changed'));
		mount();
		fireEvent.click(await screen.findByText(/game.zip/));
		fireEvent.change(await screen.findByLabelText('검토 사유'), { target: { value: '실행 구조 누락' } });
		fireEvent.click(screen.getByRole('button', { name: '거절' }));
		await screen.findByRole('alert');
		expect(post).toHaveBeenCalledWith('/api/admin/build-reviews/review-1/decision', {
			decision: 'REJECTED',
			version: 1,
			reason: '실행 구조 누락',
		});
	});
	it('uses a fixed entry and searches the full source inventory without rendering every path on open', async () => {
		const files = Array.from({ length: 220 }, (_, index) => ({ path: 'Web/data-' + index, bytes: 1024 }));
		const fixed = { ...review, inspection: { ...review.inspection, reasons: ['unverified-web-export'], entryPath: 'b.html', files } };
		vi.spyOn(api, 'get').mockImplementation(async path => path.endsWith('/review-1') ? fixed : [fixed]);
		mount();
		fireEvent.click(await screen.findByText(/game.zip/));
		expect(await screen.findByText('b.html')).toBeTruthy();
		expect(screen.queryByLabelText('실행 HTML')).toBeNull();
		expect(screen.queryByText(/Web\/data-0 /)).toBeNull();
		fireEvent.click(screen.getByText(/파일 목록/));
		expect(await screen.findByText(/Web\/data-0 /)).toBeTruthy();
		expect(screen.queryByText(/Web\/data-219 /)).toBeNull();
		fireEvent.change(screen.getByLabelText('파일 경로 검색'), { target: { value: 'data-219' } });
		expect(screen.getByText(/Web\/data-219 /)).toBeTruthy();
	});

	it('does not offer a second decision when another operator has already finished', async () => {
		vi.spyOn(api, 'get').mockImplementation(async path => path.endsWith('/review-1') ? { ...review, decision: 'APPROVED', version: 2 } : [review]);
		mount();
		fireEvent.click(await screen.findByText(/game.zip/));
		expect(await screen.findByText(/이미 처리된 검토/)).toBeTruthy();
		expect(screen.queryByRole('button', { name: '허용' })).toBeNull();
	});

	it('shows an empty queue', async () => {
		vi.spyOn(api, 'get').mockResolvedValue([]);
		mount();
		await screen.findByText('검토 대기 중인 빌드가 없습니다.');
	});
});
