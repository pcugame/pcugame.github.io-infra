/* @vitest-environment jsdom */
import { resetDirectUploadTasksForTests } from '../lib/upload/directUploadTask';
afterEach(resetDirectUploadTasksForTests);


import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { StrictMode } from 'react';
import { ProjectPreviewPanel } from '../components/project/ProjectPreviewModal';
import { MemoryRouter, useLocation } from 'react-router-dom';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { DirectAssetUploadCompletionResponse, ProjectSubmissionItemStatus, ProjectSubmissionManifestItem } from '../contracts';
import { ProjectSubmissionStudio } from '../features/project-submission/studio/ProjectSubmissionStudio';

const controls = vi.hoisted(() => ({
	role: 'USER',
	email: '20260001@pcu.ac.kr',
	studentId: '20260001' as string | undefined,
	visibilityEnabled: true,
	config: vi.fn(),
	years: vi.fn(),
	getApi: vi.fn(),
	submit: vi.fn(),
	status: vi.fn(),
	finalize: vi.fn(),
	cancel: vi.fn(),
	upload: vi.fn(),
	getUploadStatus: vi.fn(),
	cancelUpload: vi.fn(),
	waitReady: vi.fn(),
}));
vi.mock('../lib/env', () => ({ env: { get VISIBILITY_CONTROLS_ENABLED() { return controls.visibilityEnabled; }, BASE_PATH: '/' } }));
vi.mock('../features/auth', () => ({
	useMe: () => ({ user: { id: 9, name: '홍길동', studentId: controls.studentId, email: controls.email, role: controls.role } }),
}));
vi.mock('../lib/api', async (importOriginal) => ({
	...(await importOriginal<typeof import('../lib/api')>()),
	publicApi: { getUploadConfig: controls.config },
	adminExhibitionApi: { list: controls.years },
}));
vi.mock('../lib/api/project-submit', () => ({ getProjectSubmitApi: controls.getApi }));
vi.mock('../lib/api/game-upload', () => ({
	uploadDirectAssetFile: controls.upload,
	getDirectAssetUploadStatus: controls.getUploadStatus,
	cancelDirectAssetUploadSession: controls.cancelUpload,
	waitForDirectAssetReady: controls.waitReady,
}));

let items: ProjectSubmissionItemStatus[];
const draft = () => ({
	id: 73,
	slug: 'new-project',
	year: 2026,
	status: 'DRAFT',
	submissionId: 'submission-73',
	items,
	adminEditUrl: '/admin/projects/73/edit',
});
beforeEach(() => {
	vi.stubGlobal('ResizeObserver', class { observe() {} disconnect() {} });
	items = [];
	controls.role = 'USER';
	controls.email = '20260001@pcu.ac.kr';
	controls.studentId = '20260001';
	controls.visibilityEnabled = true;
	class TestURL extends URL {}
	TestURL.createObjectURL = vi.fn(() => 'blob:poster');
	TestURL.revokeObjectURL = vi.fn();
	vi.stubGlobal('URL', TestURL);
	Element.prototype.scrollIntoView = vi.fn();
	controls.config.mockResolvedValue({ materialMaxCount: 10, materialMaxBytes: 50 * 1024 * 1024 });
	controls.years.mockResolvedValue({
		items: [{ id: 26, year: 2026, title: '졸업전시', isUploadEnabled: true, isModificationEnabled: true }],
	});
	controls.getApi.mockReturnValue({
		submit: controls.submit,
		getSubmission: controls.status,
		finalizeSubmission: controls.finalize,
		cancelSubmission: controls.cancel,
	});
	controls.submit.mockImplementation(({ formData }: { formData: FormData }) => {
		const payload = JSON.parse(String(formData.get('payload'))) as {
			manifest: ProjectSubmissionManifestItem[];
		};
		items = payload.manifest.map((item, index) => ({ ...item, id: `item-${index}`, state: 'EXPECTED' }));
		return Promise.resolve(draft());
	});
	controls.status.mockImplementation(() => Promise.resolve({ state: 'PENDING', items }));
	controls.upload.mockImplementation(() => new Promise(() => undefined));
});
afterEach(() => {
	cleanup();
	window.sessionStorage.clear(); window.localStorage.clear();
	vi.resetAllMocks();
	vi.unstubAllGlobals();
});

function LocationProbe() { return <output data-testid="location">{useLocation().pathname}</output>; }

function mount(mode: 'admin' | 'user' = 'user') {
	controls.role = mode === 'admin' ? 'ADMIN' : 'USER';
	return render(
		<MemoryRouter>
			<QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}>
				<ProjectSubmissionStudio mode={mode} />
				<LocationProbe />
			</QueryClientProvider>
		</MemoryRouter>,
	);
}
async function enterMetadata(visibility: 'PUBLIC' | 'STAFF' | 'AUTHENTICATED' = 'STAFF') {
	const exhibition = await screen.findByLabelText(/전시회/);
	fireEvent.change(exhibition, { target: { value: (await screen.findByRole('option', { name: /2026/ }) as HTMLOptionElement).value } });
	fireEvent.change(screen.getByLabelText('작품명 *'), { target: { value: '선택한 작품' } });
	fireEvent.change(screen.getByLabelText('공개 범위'), { target: { value: visibility } });
}
function select(container: HTMLElement, zone: 'poster' | 'native' | 'web' | 'video' | 'materials', files: File[]) {
	const labels = { poster: '포스터', native: '네이티브', web: '웹 빌드', video: '동영상', materials: '기타 자료' };
	fireEvent.click(screen.getByRole('tab', { name: new RegExp(`^${labels[zone]}`) }));
	fireEvent.change(container.querySelector(`[data-file-group="${zone}"] input[type="file"]`)!, {
		target: { files },
	});
}

async function goTo(step: number) {
	fireEvent.click(screen.getByRole('navigation', { name: '작품 작성 단계' }).querySelectorAll('button')[step]!);
	await act(async () => { await Promise.resolve(); });
}

describe('submission studio', () => {
	it.each([0, 1, 2, 3])('shows the submit action and submits complete input from step %i', async step => {
		mount();
		expect((screen.getByRole('button', { name: '저장' }) as HTMLButtonElement).disabled).toBe(true);
		await enterMetadata();
		await goTo(step);
		const button = screen.getByRole('button', { name: '저장' }) as HTMLButtonElement;
		expect(button.disabled).toBe(false);
		fireEvent.click(button);
		await waitFor(() => expect(controls.submit).toHaveBeenCalledOnce());
	});

	it('retains errors on focus and clears each corrected field without another navigation attempt', async () => {
		mount();
		await goTo(3);
		expect((screen.getByRole('button', { name: '저장' }) as HTMLButtonElement).disabled).toBe(true);
		fireEvent.submit(document.querySelector('.submission-studio__sheet form')!);
		await screen.findByText('제목을 입력하세요.');
		const title = screen.getByLabelText('작품명 *');
		const exhibition = screen.getByLabelText(/전시회/);
		fireEvent.focus(title);
		fireEvent.blur(title);
		expect(title.getAttribute('aria-invalid')).toBe('true');
		fireEvent.change(title, { target: { value: '입력한 작품' } });
		await waitFor(() => expect(title.getAttribute('aria-invalid')).not.toBe('true'));
		expect(exhibition.getAttribute('aria-invalid')).toBe('true');
		fireEvent.change(exhibition, { target: { value: (await screen.findByRole('option', { name: /2026/ }) as HTMLOptionElement).value } });
		await waitFor(() => expect(exhibition.getAttribute('aria-invalid')).not.toBe('true'));
		expect(screen.queryByText('표시된 입력 내용을 확인해주세요. 작성한 내용과 선택한 파일은 유지됩니다.')).toBeNull();
	});

	it('allows browsing before validation, preserves files, and never submits from the final arrow', async () => {
		const { container } = mount();
		expect(screen.queryByRole('group', { name: '실행 환경' })).toBeNull();
		const previous = screen.getByRole('button', { name: '이전 작성 단계' }) as HTMLButtonElement;
		const next = screen.getByRole('button', { name: '다음 작성 단계' }) as HTMLButtonElement;
		expect(previous.disabled).toBe(true);
		expect(screen.queryByRole('button', { name: '다음 단계 →' })).toBeNull();
		expect(screen.queryByRole('button', { name: '← 이전 단계' })).toBeNull();
		expect(next.classList.contains('is-ready')).toBe(false);
		expect(within(screen.getByRole('navigation', { name: '작품 작성 단계' })).getAllByRole('button').map(button => button.textContent)).toEqual(['1작품 소개', '2게임 정보', '3파일 업로드', '4미리보기']);
		fireEvent.click(next);
		await screen.findByRole('heading', { name: '게임 정보' });
		expect(screen.queryByText('제목을 입력하세요.')).toBeNull();
		await goTo(3);
		expect((screen.getByRole('button', { name: '저장' }) as HTMLButtonElement).disabled).toBe(true);
		fireEvent.submit(document.querySelector('.submission-studio__sheet form')!);
		await screen.findByText('제목을 입력하세요.');
		expect(screen.getByRole('heading', { name: '작품 소개' })).toBeTruthy();
		await enterMetadata();
		await waitFor(() => expect(next.classList.contains('is-ready')).toBe(false));
		fireEvent.click(next);
		await screen.findByRole('heading', { name: '게임 정보' });
		expect(screen.getByRole('group', { name: '실행 환경' })).toBeTruthy();
		expect(screen.queryByRole('button', { name: '네이티브 파일 선택' })).toBeNull();
		fireEvent.click(next);
		await screen.findByRole('heading', { name: '파일 업로드' });
		expect(screen.queryByRole('group', { name: '실행 환경' })).toBeNull();
		select(container, 'native', [new File(['zip'], 'retained.zip', { type: 'application/zip' })]);
		fireEvent.click(next);
		await screen.findByRole('region', { name: '전시 화면 미리보기' });
		expect(next.disabled).toBe(true);
		fireEvent.click(next);
		expect(controls.submit).not.toHaveBeenCalled();
		fireEvent.click(previous);
		await screen.findByRole('heading', { name: '파일 업로드' });
		expect(screen.getByText('retained.zip', { selector: 'strong' })).toBeTruthy();
		expect(container.querySelector('[data-step-direction="backward"]')).toBeTruthy();
		expect(controls.upload).not.toHaveBeenCalled();
	});

	it('keeps upload navigation unhighlighted when optional assets are added or removed', async () => {
		const { container } = mount();
		await enterMetadata('PUBLIC');
		await goTo(2);
		const next = screen.getByRole('button', { name: '다음 작성 단계' });
		expect(next.classList.contains('is-ready')).toBe(false);
		select(container, 'native', [new File(['zip'], 'native.zip', { type: 'application/zip' })]);
		select(container, 'web', [new File(['zip'], 'web.zip', { type: 'application/zip' })]);
		select(container, 'video', [new File(['video'], 'demo.mp4', { type: 'video/mp4' })]);
		expect(next.classList.contains('is-ready')).toBe(false);
		select(container, 'materials', [new File(['image'], 'photo.png', { type: 'image/png' })]);
		await waitFor(() => expect(next.classList.contains('is-ready')).toBe(false));
		fireEvent.keyDown(screen.getByRole('button', { name: 'photo.png 더보기' }), { key: 'Enter' });
  fireEvent.click(screen.getByRole('menuitem', { name: '선택 취소' }));
		await waitFor(() => expect(next.classList.contains('is-ready')).toBe(false));
		expect(controls.upload).not.toHaveBeenCalled();
	});

	it('returns invalid runtime requirements to the second step and retains their values', async () => {
		mount();
		await enterMetadata();
		await goTo(1);
		fireEvent.change(screen.getByLabelText('필수 하드웨어'), { target: { value: 'x'.repeat(1001) } });
		await goTo(3);
		expect((screen.getByRole('button', { name: '저장' }) as HTMLButtonElement).disabled).toBe(true);
		fireEvent.submit(document.querySelector('.submission-studio__sheet form')!);
		await screen.findByRole('group', { name: '실행 환경' });
		expect((screen.getByLabelText('필수 하드웨어') as HTMLTextAreaElement).value).toHaveLength(1001);
		expect(screen.getByLabelText('필수 하드웨어').getAttribute('aria-invalid')).toBe('true');
		expect(controls.submit).not.toHaveBeenCalled();
	});

	it('updates the live preview and routes invalid hidden fields back to the right step', async () => {
		mount();
		await enterMetadata();
		expect(within(screen.getByRole('article', { name: '전시 카드 미리보기' })).getByRole('heading', { name: '선택한 작품' })).toBeTruthy();
		await goTo(3);
		fireEvent.change(screen.getByLabelText('작품명 *'), { target: { value: '' } });
		expect((screen.getByRole('button', { name: '저장' }) as HTMLButtonElement).disabled).toBe(true);
		fireEvent.submit(document.querySelector('.submission-studio__sheet form')!);
		await screen.findByText('제목을 입력하세요.');
		expect(screen.getByLabelText('작품명 *').closest('[hidden]')).toBeNull();
		expect(controls.submit).not.toHaveBeenCalled();
	});

	it('uses the exhibition card and supports both public display modes', async () => {
		mount();
		await enterMetadata();
		const card = screen.getByRole('article', { name: '전시 카드 미리보기' });
		expect(card.classList.contains('archive-grid--poster')).toBe(true);
		expect(within(card).getByText('20260001 홍길동')).toBeTruthy();
		fireEvent.click(screen.getByRole('button', { name: '카드형' }));
		expect(card.classList.contains('archive-grid--poster')).toBe(false);
		fireEvent.click(within(card).getByRole('button'));
		expect(screen.getByRole('region', { name: '전시 화면 미리보기' })).toBeTruthy();
		expect(screen.queryByRole('dialog')).toBeNull();
		expect(screen.getByRole('button', { name: '카드형' }).getAttribute('aria-pressed')).toBe('true');
		fireEvent.click(screen.getByRole('button', { name: '포스터형' }));
		expect(screen.getByRole('article', { name: '전시 카드 미리보기' }).classList.contains('archive-grid--poster')).toBe(true);
		await goTo(0);
		expect(screen.getByRole('button', { name: '포스터형' }).getAttribute('aria-pressed')).toBe('true');
	});

	it.each([{ step: 0, next: '게임 정보' }, { step: 1, next: '파일 업로드' }, { step: 2, next: '미리보기' }])('does not create a submission when Enter submits step $step', async ({ step, next }) => {
		const { container } = mount();
		await enterMetadata('PUBLIC');
		await goTo(step);
		fireEvent.submit(container.querySelector('form')!);
		await screen.findByRole('heading', { name: next });
		expect(controls.submit).not.toHaveBeenCalled();
		expect(controls.upload).not.toHaveBeenCalled();
	});


	it('lets students return to the editor when only an operator decision remains', async () => {
		controls.config.mockResolvedValue({ materialMaxCount: 5, materialMaxBytes: 50 * 1024 * 1024, buildPackageReviewEnabled: true });
		const { container } = mount();
		await enterMetadata();
		await goTo(2);
		expect(await screen.findByText(/실행 HTML과 필요한 파일/)).toBeTruthy();
		select(container, 'web', [new File(['zip'], 'web.zip', { type: 'application/zip' })]);
		controls.upload.mockImplementation((_owner, _file, kind, _progress, options) => {
			const session = {
				sessionId: 'review-session', owner: { type: 'PROJECT', id: 73 }, kind, generation: 1, partSizeBytes: 16,
				totalParts: 1, expiresAt: '2030-01-01T00:00:00.000Z', sourceIdentityAlgorithm: 'SHA256_BLOCK_MANIFEST_V1',
				sourceIdentity: 'a'.repeat(64),
			};
			options.onSession(session);
			return Promise.resolve({ status: 'AWAITING_REVIEW', sessionId: session.sessionId, generation: 1, sizeBytes: 3 });
		});
		controls.waitReady.mockImplementation(() => new Promise(() => undefined));
		fireEvent.click(screen.getByRole('button', { name: '저장' }));
		const leave = await screen.findByRole('button', { name: '작품 편집으로 돌아가기' });
		expect(controls.finalize).not.toHaveBeenCalled();
		expect(controls.cancel).not.toHaveBeenCalled();
		fireEvent.click(leave);
		await waitFor(() => expect(screen.getByTestId('location').textContent).toBe('/admin/projects/73/edit'));
		expect(controls.upload).toHaveBeenCalledOnce();
	});

	it('assigns identical ZIPs by area and retains them across steps without uploading', async () => {
		const { container } = mount();
		await enterMetadata();
		await goTo(2);
		const zip = new File(['zip'], 'same.zip', { type: 'application/zip' });
		for (const zone of ['native', 'web', 'materials'] as const) select(container, zone, [zip]);
		await goTo(0);
		await goTo(3);
		expect(controls.upload).not.toHaveBeenCalled();
		fireEvent.click(screen.getByRole('button', { name: '저장' }));
		await waitFor(() => expect(controls.upload).toHaveBeenCalledTimes(3));
		expect(items.map(item => item.kind)).toEqual(['GAME', 'WEBGL', 'ATTACHMENT']);
	});

	it.each(['user', 'admin'] as const)('%s sends metadata and all selected file kinds through the existing staged upload flow', async mode => {
		const { container } = mount(mode);
		await enterMetadata('PUBLIC');
  fireEvent.change(screen.getByLabelText('한 줄 소개 공개 시 필수'), { target: { value: '게임 소개' } });
		await goTo(1);
		fireEvent.click(screen.getByLabelText('PC'));
		await goTo(2);
		await waitFor(() => expect(controls.config).toHaveBeenCalled());
		select(container, 'poster', [new File(['poster'], 'cover.png', { type: 'image/png' })]);
		select(container, 'native', [new File(['zip'], 'game.zip', { type: 'application/zip' })]);
		select(container, 'web', [new File(['zip'], 'webgl.zip', { type: 'application/zip' })]);
		select(container, 'video', [new File(['video'], 'video.mp4', { type: 'video/mp4' })]);
		select(container, 'materials', [new File(['image'], 'image.png', { type: 'image/png' }), new File(['doc'], 'readme.md', { type: 'text/markdown' })]);
		await goTo(0);
		await goTo(3);
		expect(controls.upload).not.toHaveBeenCalled();
		fireEvent.click(screen.getByRole('button', { name: '공개 제출' }));
		await waitFor(() => expect(controls.upload).toHaveBeenCalledTimes(6));
		expect(controls.getApi).toHaveBeenCalledWith(mode);
		const data = controls.submit.mock.calls[0]![0].formData as FormData;
		expect([...data.keys()]).toEqual(['payload']);
		expect(JSON.parse(String(data.get('payload')))).toMatchObject({ title: '선택한 작품', platforms: ['PC'] });
		expect(items.map(item => item.kind).sort()).toEqual(['DOCUMENT', 'GAME', 'IMAGE', 'POSTER', 'VIDEO', 'WEBGL']);
		for (const call of controls.upload.mock.calls) {
			const item = items.find(item => item.kind === call[2])!;
			expect(call[4].submissionItem).toEqual({ id: item.id, clientToken: item.clientToken });
		}
		expect(screen.queryByRole('dialog')).toBeNull();
  expect(screen.getByRole('tab', { name: /^포스터/ }).getAttribute('aria-selected')).toBe('true');
		expect((screen.getByRole('button', { name: '업로드 처리 중…' }) as HTMLButtonElement).disabled).toBe(true);
	});

	it('enforces the user exhibition lock even on a direct submit event', async () => {
		controls.years.mockResolvedValue({ items: [{ id: 26, year: 2026, title: '잠긴 전시', isUploadEnabled: false }] });
		const { container } = mount();
		await enterMetadata();
		await goTo(3);
		expect((screen.getByRole('button', { name: '저장' }) as HTMLButtonElement).disabled).toBe(true);
		fireEvent.submit(container.querySelector('form')!);
		expect(controls.submit).not.toHaveBeenCalled();
	});

	it('restores a saved project in its editor without creating another project', async () => {
  window.sessionStorage.setItem('pcu.pending-project-submission:user:9', JSON.stringify({ id: 73, slug: 'saved', year: 2026, status: 'DRAFT', submissionId: 'saved', items: [], adminEditUrl: '/admin/projects/73/edit' }));
  mount();
  await waitFor(() => expect(screen.getByTestId('location').textContent).toBe('/admin/projects/73/edit'));
  expect(controls.submit).not.toHaveBeenCalled();
 });

	it('preserves an in-flight second image when a status refresh marks the first image READY', async () => {
		const first = new File(['first'], 'first.png', { type: 'image/png' });
		const second = new File(['second'], 'second.png', { type: 'image/png' });
		const poster = new File(['poster'], 'poster.png', { type: 'image/png' });
		let finishPoster!: (value: DirectAssetUploadCompletionResponse) => void;
		controls.upload.mockImplementation((_owner, file: File, kind, _progress, options): Promise<DirectAssetUploadCompletionResponse> => {
			const session = {
				sessionId: file.name,
				owner: { type: 'PROJECT', id: 73 },
				kind,
				generation: 1,
				partSizeBytes: 16,
				totalParts: 1,
				expiresAt: '2026-10-01T00:00:00.000Z',
				sourceIdentityAlgorithm: 'SHA256_BLOCK_MANIFEST_V1',
				sourceIdentity: 'a'.repeat(64),
			};
			options.onSession(session);
			if (file === first) return Promise.resolve({ status: 'READY', sessionId: file.name, generation: 1, sizeBytes: file.size });
			if (file === poster)
				return new Promise((resolve) => {
					finishPoster = resolve;
				});
			return new Promise(() => undefined);
		});
		const { container } = mount();
		await enterMetadata();
		await goTo(2);
		select(container, 'poster', [poster]);
		select(container, 'materials', [first, second]);
		await goTo(3);
		fireEvent.click(screen.getByRole('button', { name: '저장' }));
		await waitFor(() => expect(controls.upload).toHaveBeenCalledTimes(3));
		items = items.map((item) =>
			item.slot === 'image:0' || item.kind === 'POSTER' ? { ...item, state: 'READY' } : item,
		);
		await act(async () => {
			finishPoster({ status: 'READY', sessionId: poster.name, generation: 1, sizeBytes: poster.size });
		});
		await waitFor(() => expect(controls.status.mock.calls.length).toBeGreaterThanOrEqual(2));
		expect(controls.upload.mock.calls.map((call) => call[1].name).sort()).toEqual([
			'first.png',
			'poster.png',
			'second.png',
		]);
		const secondCall = controls.upload.mock.calls.find((call) => call[1] === second)!;
		const secondItem = items.find((item) => item.slot === 'image:1')!;
		expect(secondCall[4].submissionItem).toEqual({ id: secondItem.id, clientToken: secondItem.clientToken });
		expect(document.querySelector('[data-file-group="materials"] .material-file')?.textContent).toContain('first.png');
	});

	it('restores a pending upload in the saved editor without creating another project', async () => {
  items = [{ id: 'image-0', kind: 'IMAGE', slot: 'image:0', clientToken: 'token-0', required: true, state: 'EXPECTED' }];
  window.sessionStorage.setItem('pcu.pending-project-submission:user:9', JSON.stringify(draft()));
  mount();
  await waitFor(() => expect(window.sessionStorage.getItem('pcu.pending-project-submission:user:9')).toBeNull());
  expect(controls.submit).not.toHaveBeenCalled(); expect(controls.upload).not.toHaveBeenCalled();
 });

	it('retries a failed native build with its original manifest binding', async () => {
		controls.upload.mockRejectedValueOnce(new Error('network failure'));
		const { container } = mount();
		await enterMetadata();
		await goTo(2);
		select(container, 'native', [new File(['zip'], 'retry.zip')]);
		await goTo(3);
		fireEvent.click(screen.getByRole('button', { name: '저장' }));
		fireEvent.click(await screen.findByRole('button', { name: /재시도$/ }));
		await waitFor(() => expect(controls.upload).toHaveBeenCalledTimes(2));
		expect(controls.upload.mock.calls[1]![4].submissionItem).toEqual(controls.upload.mock.calls[0]![4].submissionItem);
	});
	it('retains the administrator override for a locked exhibition', async () => {
		controls.years.mockResolvedValue({ items: [{ id: 26, year: 2026, title: '잠긴 전시', isUploadEnabled: false }] });
		mount('admin');
		await enterMetadata();
		await goTo(2);
		fireEvent.click(screen.getByRole('tab', { name: /^네이티브/ }));
		expect((screen.getByRole('button', { name: '네이티브 파일 선택' }) as HTMLButtonElement).disabled).toBe(false);
		await goTo(3);
		fireEvent.click(screen.getByRole('button', { name: '저장' }));
		await waitFor(() => expect(controls.submit).toHaveBeenCalledOnce());
	});

});

describe.each(['user', 'admin'] as const)('%s optional submission assets', mode => {
 const recommended = [
  { zone: 'native', label: '네이티브 빌드', name: 'native.zip' },
  { zone: 'web', label: '웹 빌드', name: 'web.zip' },
  { zone: 'video', label: '동영상', name: 'video.mp4' },
  { zone: 'materials', label: '사진', name: 'photo.png' },
 ] as const;
 it.each(recommended)('keeps $label optional after selection and removal', async entry => {
  const { container } = mount(mode);
  await enterMetadata('STAFF');
  await goTo(2);
  expect(screen.getByText('공개하려면 포스터·네이티브 게임·동영상이 필요합니다. WebGL·스크린샷·기타 자료는 선택입니다.')).toBeTruthy();
  const checklist = screen.getByRole('region', { name: '필수 정보 준비' });
  expect(within(checklist).getByText('3 / 3')).toBeTruthy();
  select(container, entry.zone, [new File(['data'], entry.name)]);
  expect(within(checklist).getByText(entry.label).closest('li')?.textContent).toContain('선택 완료');
  fireEvent.keyDown(screen.getByRole('button', { name: `${entry.name} 더보기` }), { key: 'Enter' });
  fireEvent.click(screen.getByRole('menuitem', { name: '선택 취소' }));
  expect(within(checklist).getByText(entry.label).closest('li')?.textContent).toContain('선택 안 함');
  await goTo(3);
  const submit = screen.getByRole('button', { name: '저장' }) as HTMLButtonElement;
  expect(submit.disabled).toBe(false);
  fireEvent.click(submit);
  await waitFor(() => expect(controls.submit).toHaveBeenCalledOnce());
  expect(items).toHaveLength(0);
  expect(controls.upload).not.toHaveBeenCalled();
 });
 it('blocks public submission without required content while private saving remains available', async () => {
  const { container } = mount(mode);
  await enterMetadata('PUBLIC'); await goTo(3);
  fireEvent.submit(container.querySelector('form')!);
  expect(controls.submit).not.toHaveBeenCalled();
  expect((screen.getByRole('button', { name: '공개 제출' }) as HTMLButtonElement).disabled).toBe(true);
  await goTo(0); fireEvent.change(screen.getByLabelText('공개 범위'), { target: { value: 'STAFF' } });
  fireEvent.click(screen.getByRole('button', { name: '저장' }));
  await waitFor(() => expect(controls.submit).toHaveBeenCalledOnce());
 });
});


it('shows the fourth-step preview at the public modal size with local media and refreshes it after editing', async () => {
	vi.mocked(URL.createObjectURL).mockImplementation(blob => `blob:${(blob as File).name}`);
	const { container } = mount();
	await enterMetadata('PUBLIC');
	fireEvent.change(screen.getByLabelText(/^한 줄 소개/), { target: { value: '미리보기 소개문' } });
	fireEvent.change(screen.getByLabelText(/^상세 설명/), { target: { value: '미리보기 상세 내용' } });
	await goTo(2);
	select(container, 'native', [new File(['zip'], 'game.zip')]);
	select(container, 'web', [new File(['zip'], 'web.zip')]);
	select(container, 'video', [new File(['video'], 'clip.mp4')]);
	select(container, 'materials', [new File(['image'], 'first.png')]);
	await goTo(3);
	const preview = screen.getByRole('region', { name: '전시 화면 미리보기' });
	expect(within(preview).getByRole('heading', { name: '선택한 작품' })).toBeTruthy();
	expect(within(preview).getByText('미리보기 소개문')).toBeTruthy();
	expect(within(preview).getByText('미리보기 상세 내용')).toBeTruthy();
	expect(preview.querySelector('video')?.getAttribute('src')).toBe('blob:clip.mp4');
	expect(preview.querySelector('video')?.hasAttribute('controls')).toBe(true);
	expect(screen.queryByText('제출 전 확인')).toBeNull();
	expect(screen.queryByRole('button', { name: /^(전체 )?미리보기/ })).toBeNull();
	expect(document.body.style.overflow).not.toBe('hidden');
	expect((within(preview).getByRole('button', { name: '플레이해보기' }) as HTMLButtonElement).disabled).toBe(true);
	fireEvent.click(within(preview).getByRole('button', { name: /사진 1/ }));
	expect(preview.querySelector('.modal-visual__img')?.getAttribute('src')).toBe('blob:first.png');
	fireEvent.click(within(preview).getByRole('button', { name: '확대해서 보기' }));
	expect(screen.getByAltText('확대 이미지')).toBeTruthy();
	fireEvent.keyDown(document, { key: 'Escape' });
	expect(screen.queryByAltText('확대 이미지')).toBeNull();
	expect(screen.getByRole('region', { name: '전시 화면 미리보기' })).toBe(preview);
	expect(controls.submit).not.toHaveBeenCalled();
	expect(controls.upload).not.toHaveBeenCalled();
	await goTo(2);
	fireEvent.click(screen.getByRole('tab', { name: /^기타 자료/ }));
	fireEvent.keyDown(screen.getByRole('button', { name: 'first.png 더보기' }), { key: 'Enter' });
	fireEvent.click(screen.getByRole('menuitem', { name: '선택 취소' }));
	expect(URL.revokeObjectURL).toHaveBeenCalledWith('blob:first.png');
	expect(URL.revokeObjectURL).toHaveBeenCalledWith('blob:clip.mp4');
	select(container, 'materials', [new File(['image'], 'replacement.png')]);
	await goTo(0);
	fireEvent.change(screen.getByLabelText('작품명 *'), { target: { value: '변경한 작품' } });
	await goTo(3);
	const updated = screen.getByRole('region', { name: '전시 화면 미리보기' });
	expect(within(updated).getByRole('heading', { name: '변경한 작품' })).toBeTruthy();
	fireEvent.click(within(updated).getByRole('button', { name: /사진 1/ }));
	expect(updated.querySelector('.modal-visual__img')?.getAttribute('src')).toBe('blob:replacement.png');
	expect((screen.getByRole('button', { name: '공개 제출' }) as HTMLButtonElement).disabled).toBe(true);
});


it('keeps preview media URLs live through StrictMode and releases them on unmount', () => {
	const live = new Set<string>();
	let serial = 0;
	vi.mocked(URL.createObjectURL).mockImplementation(() => { const url = `blob:preview-${++serial}`; live.add(url); return url; });
	vi.mocked(URL.revokeObjectURL).mockImplementation(url => { live.delete(url); });
	const { container, unmount } = render(<StrictMode><ProjectPreviewPanel values={{ title: 'Media preview', members: [] }} poster={null} images={[new File(['image'], 'photo.png')]} videos={[new File(['video'], 'clip.mp4')]} game={null} /></StrictMode>);
	expect(live.has(container.querySelector('video')!.getAttribute('src')!)).toBe(true);
	fireEvent.error(container.querySelector('video')!);
	expect(screen.getByText(/이 브라우저에서 미리 재생할 수 없는 영상/)).toBeTruthy();
	fireEvent.click(screen.getByRole('button', { name: /사진 1/ }));
	expect(live.has(container.querySelector('.modal-visual__img')!.getAttribute('src')!)).toBe(true);
	unmount();
	expect(live.size).toBe(0);
});


describe.each(['user', 'admin'] as const)('%s registration enhancements', mode => {
	const backLabel = mode === 'admin' ? '작품 관리로 돌아가기' : '내 작품으로 돌아가기';
	it('swaps complete rows, preserves identity after add/remove, and submits preview order', async () => {
		let finishSave!: (value: ReturnType<typeof draft>) => void;
		controls.submit.mockImplementationOnce(() => new Promise(resolve => { finishSave = resolve; }));
		const { container } = mount(mode);
		await enterMetadata();
		await goTo(1);
		expect((screen.getByRole('button', { name: '참여 학생 1 위로' }) as HTMLButtonElement).disabled).toBe(true);
		expect((screen.getByRole('button', { name: '참여 학생 1 아래로' }) as HTMLButtonElement).disabled).toBe(true);
		fireEvent.click(screen.getByRole('button', { name: /학생 추가/ }));
		const rows = () => Array.from(container.querySelectorAll('.member-row'));
		fireEvent.change(within(rows()[1] as HTMLElement).getByLabelText('이름'), { target: { value: '김학생' } });
		fireEvent.change(within(rows()[1] as HTMLElement).getByLabelText('학번'), { target: { value: '20260002' } });
		fireEvent.click(screen.getByRole('button', { name: '참여 학생 2 위로' }));
		fireEvent.click(screen.getByRole('button', { name: /학생 추가/ }));
		// Adding/removing after a swap must not attach the signed-in user to the new first row.
		fireEvent.click(within(rows()[2] as HTMLElement).getByRole('button', { name: '삭제' }));
		expect(rows().map(row => Array.from(row.querySelectorAll('input')).map(input => input.value))).toEqual([
			['김학생', '20260002'], ['홍길동', '20260001'],
		]);
		fireEvent.click(screen.getByRole('button', { name: '참여 학생 1 아래로' }));
		fireEvent.click(screen.getByRole('button', { name: '참여 학생 1 아래로' }));
		await goTo(3);
		const preview = screen.getByRole('region', { name: '전시 화면 미리보기' });
		expect(Array.from(preview.querySelectorAll('.modal-member')).map(node => node.firstChild?.textContent?.trim())).toEqual(['김학생', '홍길동']);
		fireEvent.click(screen.getByRole('button', { name: '저장' }));
		await waitFor(() => expect(controls.submit).toHaveBeenCalledOnce());
		const payload = JSON.parse(String(controls.submit.mock.calls[0][0].formData.get('payload')));
		expect(payload.members).toEqual([
			{ name: '김학생', studentId: '20260002' },
			{ name: '홍길동', studentId: '20260001', ...(mode === 'admin' ? { userId: 9 } : {}) },
		]);
		expect((screen.getByRole('button', { name: backLabel, hidden: true }) as HTMLButtonElement).disabled).toBe(true);
		fireEvent.click(screen.getByRole('button', { name: backLabel, hidden: true }));
		expect(screen.getByTestId('location').textContent).toBe('/');
		await act(async () => { finishSave(draft()); });
		await waitFor(() => expect(screen.getByTestId('location').textContent).toBe(draft().adminEditUrl));
	});
	it('does not autofill a replacement after the original row is deleted', async () => {
		const { container } = mount(mode);
		await goTo(1);
		fireEvent.click(screen.getByRole('button', { name: /학생 추가/ }));
		fireEvent.click(screen.getByRole('button', { name: '참여 학생 2 위로' }));
		fireEvent.click(screen.getByRole('button', { name: /학생 추가/ }));
		expect(Array.from(container.querySelectorAll('.member-row input')).map(input => (input as HTMLInputElement).value)).toEqual(['', '', '홍길동', '20260001', '', '']);
		fireEvent.click(within(container.querySelectorAll('.member-row')[1] as HTMLElement).getByRole('button', { name: '삭제' }));
		expect(Array.from(container.querySelectorAll('.member-row input')).map(input => (input as HTMLInputElement).value)).toEqual(['', '', '', '']);
	});
	it('returns directly when pristine and confirms cancellation or approval for input', async () => {
		const { unmount } = mount(mode);
		fireEvent.click(screen.getByRole('button', { name: backLabel }));
		expect(screen.queryByRole('alertdialog')).toBeNull();
		expect(screen.getByTestId('location').textContent).toBe(mode === 'admin' ? '/admin/projects' : '/me/projects');
		unmount();
		mount(mode);
		await enterMetadata();
		fireEvent.click(screen.getByRole('button', { name: backLabel }));
		expect(screen.getByRole('alertdialog', { name: '목록으로 돌아가시겠습니까?' })).toBeTruthy();
		fireEvent.click(screen.getByRole('button', { name: '계속 작성' }));
		expect(screen.getByTestId('location').textContent).toBe('/');
		fireEvent.click(screen.getByRole('button', { name: backLabel }));
		fireEvent.click(screen.getByRole('button', { name: '목록으로 돌아가기' }));
		expect(screen.getByTestId('location').textContent).toBe(mode === 'admin' ? '/admin/projects' : '/me/projects');
	});
	it('confirms leaving with only a selected file', async () => {
		const { container } = mount(mode);
		await goTo(2);
		select(container, 'native', [new File(['zip'], 'game.zip')]);
		fireEvent.click(screen.getByRole('button', { name: backLabel }));
		expect(screen.getByRole('alertdialog', { name: '목록으로 돌아가시겠습니까?' })).toBeTruthy();
		fireEvent.click(screen.getByRole('button', { name: '계속 작성' }));
		expect(screen.getByTestId('location').textContent).toBe('/');
	});
	it.each([true, false])('follows visibility feature flag %s', enabled => {
		controls.visibilityEnabled = enabled;
		mount(mode);
		expect(!!screen.queryByText('작성자·참여자는 공개 범위와 관계없이 조회할 수 있습니다.')).toBe(true);
	});
});


it.each(['user', 'admin'] as const)('keeps faculty participants blank and unlinked in the %s studio', async mode => {
 controls.email = 'A00000@pcu.ac.kr';
 controls.studentId = undefined;
 mount(mode);
 await enterMetadata();
 await goTo(1);
 expect((screen.getByLabelText('이름') as HTMLInputElement).value).toBe('');
 expect((screen.getByLabelText('학번') as HTMLInputElement).value).toBe('');
 // A same-name student must not inherit the signed-in faculty account's hidden userId.
 fireEvent.change(screen.getByLabelText('이름'), { target: { value: '홍길동' } });
 fireEvent.change(screen.getByLabelText('학번'), { target: { value: '20269999' } });
 await goTo(2);
 await goTo(1);
 expect((screen.getByLabelText('이름') as HTMLInputElement).value).toBe('홍길동');
 await goTo(3);
 fireEvent.click(screen.getByRole('button', { name: '저장' }));
 await waitFor(() => expect(controls.submit).toHaveBeenCalledOnce());
 const payload = JSON.parse(String(controls.submit.mock.calls[0][0].formData.get('payload')));
 expect(payload.members).toEqual([{ name: '홍길동', studentId: '20269999' }]);
});
