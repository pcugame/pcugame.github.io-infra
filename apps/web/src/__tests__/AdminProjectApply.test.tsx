/* @vitest-environment jsdom */
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { MemoryRouter, Route, Routes } from 'react-router-dom';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { UploadEntry } from '../lib/upload/project-files';
import type { AdminProjectDetail } from '@pcu/contracts';
import AdminProjectEditPage from '../pages/admin/AdminProjectEditPage';
import { adminMemberApi, adminProjectApi } from '../lib/api';
import { queryKeys } from '../lib/query';

const control = vi.hoisted(() => ({ role: 'ADMIN', visibilityEnabled: true, queueApply: vi.fn(), lock: vi.fn(), queueDirty: false, queueError: null as string | null, entries: [] as UploadEntry[], removals: [] as number[] }));
vi.mock('../features/auth', () => ({ useMe: () => ({ user: { role: control.role } }) }));
vi.mock('../features/admin/projects/AdminProjectAssetManager', () => ({
	AdminProjectUploadProvider: ({ children }: { children: React.ReactNode }) => children,
	AdminProjectAssetManager: ({ webglActions }: { webglActions?: React.ReactNode }) => webglActions ?? null,
	AdminProjectUploadProgress: () => null,
	AdminProjectPosterUpload: () => null,
	useAdminProjectUploadQueue: () => ({ entries: control.entries, removals: control.removals, hasChanges: control.queueDirty, isApplying: false, validationError: control.queueError, applyChanges: control.queueApply, setLocked: control.lock }),
}));
vi.mock('../lib/env', () => ({ env: { get VISIBILITY_CONTROLS_ENABLED() { return control.visibilityEnabled; } } }));
const initial = (): AdminProjectDetail => ({ publicationStatus: 'PUBLIC', version: 1, visibility: 'PUBLIC', exhibitionVisibility: 'PUBLIC', canChangeVisibility: true, id: 7, title: '기존 제목', summary: '소개', description: '설명', slug: 'project', year: 2026, platforms: [], isIncomplete: false, video: null, videos: [], status: 'PUBLISHED', sortOrder: 0, canEdit: true, members: [{ id: 10, name: '학생', studentId: '20260001', sortOrder: 0, userId: null }], assets: [] });
let stored: AdminProjectDetail;
let client: QueryClient;
function mount() {
	client = new QueryClient({ defaultOptions: { queries: { retry: false, staleTime: Infinity }, mutations: { retry: false } } });
	return render(<QueryClientProvider client={client}><MemoryRouter initialEntries={['/admin/projects/7/edit']}><Routes><Route path="/admin/projects/:id/edit" element={<AdminProjectEditPage />} /></Routes></MemoryRouter></QueryClientProvider>);
}
async function ready() { await screen.findByLabelText('작품명 *'); }
function change(label: string, value: string) { fireEvent.change(screen.getByLabelText(label), { target: { value } }); }
function goTo(step: number) { fireEvent.click(screen.getByRole('navigation', { name: '작품 작성 단계' }).querySelectorAll('button')[step]!); }
function chooseVisibility(label: string) {
 goTo(0);
 fireEvent.change(screen.getByRole('combobox', { name: '공개 여부' }), { target: { value: (screen.getByRole('option', { name: label }) as HTMLOptionElement).value } });
}
const apply = () => { const retry = screen.queryByRole('button', { name: '다시 적용' }); if (retry) return retry as HTMLButtonElement; goTo(3); return screen.getByRole('button', { name: /^(변경사항 적용|저장|공개 제출)$/ }) as HTMLButtonElement; };
beforeEach(() => {
	stored = initial(); control.entries = []; control.removals = []; control.visibilityEnabled = true; control.role = 'ADMIN'; control.queueDirty = false; control.queueError = null;
	control.queueApply.mockResolvedValue(undefined);
	vi.spyOn(adminProjectApi, 'getDetail').mockImplementation(async () => stored);
	vi.spyOn(adminProjectApi, 'update').mockImplementation(async (_id, body) => { stored = { ...stored, ...body, publicationStatus: body.publication?.status ?? stored.publicationStatus, version: (stored.version ?? 1) + 1 }; return stored; });
	vi.spyOn(adminMemberApi, 'add').mockResolvedValue({ id: 20 });
	vi.spyOn(adminMemberApi, 'update').mockResolvedValue(undefined);
	vi.spyOn(adminMemberApi, 'remove').mockResolvedValue(undefined);
});
afterEach(() => { cleanup(); client?.clear(); vi.restoreAllMocks(); vi.clearAllMocks(); });

describe('global project Apply', () => {
	const requestLabel = '임시 포스터 생성 요청 내려받기';
	it('downloads only the saved title and id without changing the project', async () => {
		mount(); await ready(); goTo(2);
		const link = screen.getByRole('link', { name: requestLabel });
		expect(link.getAttribute('download')).toBe('7.json');
		expect(JSON.parse(decodeURIComponent(link.getAttribute('href')!.split(',')[1]!)))
			.toEqual({ schema: 1, projectId: 7, title: stored.title });
		expect(adminProjectApi.update).not.toHaveBeenCalled();
		goTo(0); change('작품명 *', '새 제목'); goTo(2);
		expect(screen.queryByRole('link', { name: requestLabel })).toBeNull();
	});

	it('shows the request for terminal REJECTED (poster.failed) with no pointer', async () => {
		stored.requiredAssets = { nativeBuild: { ready: false, processing: false }, webBuild: { ready: false, processing: false }, video: { ready: false, processing: false },
			poster: { ready: false, processing: false, failed: true }, readyCount: 0, totalCount: 4, complete: false };
		mount(); await ready(); goTo(2);
		expect(screen.getByRole('link', { name: requestLabel })).toBeTruthy();
	});

	it.each(['existing', 'processing', 'student', 'queued', 'ready'])('withholds the request for %s', async reason => {
		if (reason === 'ready') {
			const missing = { ready: false, processing: false };
			stored.requiredAssets = { nativeBuild: missing, webBuild: missing, video: missing,
				poster: { ready: true, processing: false }, readyCount: 1, totalCount: 4, complete: false };
		}
		if (reason === 'existing') stored.posterAssetId = 42;
		if (reason === 'student') control.role = 'USER';
		if (reason === 'processing') {
			const missing = { ready: false, processing: false };
			stored.requiredAssets = { nativeBuild: missing, webBuild: missing, video: missing,
				poster: { ready: false, processing: true }, readyCount: 0, totalCount: 4, complete: false };
		}
		if (reason === 'queued') control.entries = [{
			id: 1, uploadId: 'local', kind: 'POSTER', zone: 'poster', status: 'pending',
		} as UploadEntry];
		mount(); await ready(); goTo(2);
		expect(screen.queryByRole('link', { name: requestLabel })).toBeNull();
	});

	it('shows only original submitter may upload when another student submission is pending', async () => {
		stored.canUploadPoster = false;
		mount(); await ready(); goTo(2);
		expect(screen.getByRole('link', { name: requestLabel })).toBeTruthy();
		expect(screen.getByText(/현재 로그인한 계정은 다른 학생의 대기 중인 초안에 업로드할 수 없습니다\. 원본 제출 학생만 포스터를 등록할 수 있습니다\./)).toBeTruthy();
	});

	it('keeps Apply visible across all steps and disables invalid input', async () => {
		mount(); await ready();
		const button = () => screen.getByRole('button', { name: /^(변경사항 적용|저장|공개 제출)$/ }) as HTMLButtonElement;
		expect(button().disabled).toBe(true);
		change('작품명 *', '새 제목');
		for (const step of [0, 1, 2, 3]) { goTo(step); expect(button().disabled).toBe(false); }
		goTo(2);
		expect(screen.queryByRole('form', { name: 'WebGL 표시 크기 설정' })).toBeNull();
        fireEvent.click(screen.getByRole('button', { name: /^웹 빌드 설정$/ }));
        const dialog = screen.getByRole('dialog', { name: '웹 빌드 설정' });
        const display = within(dialog).getByRole('form', { name: 'WebGL 표시 크기 설정' });
        expect(display.closest('.submission-studio__sheet')).toBeNull();
        expect(display.querySelector('details')).toBeNull();
        fireEvent.click(within(dialog).getByRole('button', { name: '웹 빌드 설정 닫기' }));
		goTo(0); change('작품명 *', ''); expect(button().disabled).toBe(true);
	});

 it('previews edited text and saved media, stages poster removal and restores it without saving', async () => {
  const poster = { original: { url: 'https://images.test/saved.webp', width: 480, height: 672 }, renditions: [] };
  stored = { ...stored, poster, posterAssetId: 30, assets: [
   { id: 30, kind: 'POSTER', image: poster, originalName: 'poster.webp', size: 100 },
   { id: 31, kind: 'GAME', url: '/game.zip', originalName: 'saved-game.zip', size: 200 },
  ] };
  mount(); await ready();
  const card = within(screen.getByRole('article', { name: '전시 카드 미리보기' }));
  expect(card.getByAltText('기존 제목 포스터').getAttribute('src')).toBe(poster.original.url);
  change('작품명 *', '수정 미리보기');
  expect(card.getByRole('heading', { name: '수정 미리보기' })).toBeTruthy();
  goTo(3);
  expect(screen.getByRole('link', { name: '게임 다운로드 (ZIP)' }).getAttribute('href')).toBe('/game.zip');
  control.removals = [30]; goTo(0);
  expect(card.queryByRole('img')).toBeNull();
  goTo(3); expect(document.querySelector('.project-preview-inline img')).toBeNull();
  control.removals = []; goTo(0);
  expect(card.getByAltText('수정 미리보기 포스터')).toBeTruthy();
  expect(adminProjectApi.update).not.toHaveBeenCalled();
 });

 it('uses real saved game actions and disables replacements until uploaded', async () => {
  stored = { ...stored, webglUrl: '/saved-webgl/index.html', assets: [{ id: 31, kind: 'GAME', url: '/game.zip', originalName: 'saved-game.zip', size: 200 }] };
  mount(); await ready(); goTo(3);
  const preview = () => within(screen.getByRole('region', { name: '전시 화면 미리보기' }));
  expect(preview().getByRole('link', { name: '플레이해보기' }).getAttribute('href')).toBe('/projects/7/play');
  expect(preview().getByRole('link', { name: '게임 다운로드 (ZIP)' }).getAttribute('href')).toBe('/game.zip');
  control.entries = [{ id: 1, uploadId: 'web', kind: 'WEBGL', zone: 'files', status: 'pending', file: new File(['zip'], 'replacement.zip') }];
  goTo(0); goTo(3);
  expect(preview().queryByRole('link', { name: '플레이해보기' })).toBeNull();
  expect((preview().getByRole('button', { name: '플레이해보기' }) as HTMLButtonElement).disabled).toBe(true);
  control.removals = [31]; goTo(0); goTo(3);
  expect(preview().queryByRole('link', { name: '게임 다운로드 (ZIP)' })).toBeNull();
  expect(adminProjectApi.update).not.toHaveBeenCalled();
 });

 it('keeps selected replacement media and member edits through navigation and uses document order', async () => {
  vi.stubGlobal('URL', { createObjectURL: vi.fn(() => 'blob:replacement'), revokeObjectURL: vi.fn() });
  control.entries = [{ id: 1, uploadId: 'poster', kind: 'POSTER', zone: 'poster', status: 'pending', file: new File(['image'], 'replacement.png', { type: 'image/png' }) }];
  mount(); await ready();
  goTo(1); change('참여 학생 1 이름', '변경 학생');
  const platform = screen.getByLabelText('PC');
  const member = screen.getByLabelText('참여 학생 1 이름');
  const link = screen.getByLabelText('외부 링크 1 URL');
  expect(platform.compareDocumentPosition(member) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
  expect(member.compareDocumentPosition(link) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
  goTo(3); expect(screen.getByText('변경 학생')).toBeTruthy();
  expect(document.querySelector('.project-preview-inline img')?.getAttribute('src')).toBe('blob:replacement');
  goTo(0); goTo(1);
  expect((screen.getByLabelText('참여 학생 1 이름') as HTMLInputElement).value).toBe('변경 학생');
  expect(adminMemberApi.update).not.toHaveBeenCalled();
  vi.unstubAllGlobals();
 });

 it('offers exactly private/public and applies private before file changes', async () => {
  mount(); await ready();
  expect(screen.queryByRole('switch')).toBeNull();
  chooseVisibility('비공개'); fireEvent.click(apply());
  await waitFor(() => expect(adminProjectApi.update).toHaveBeenCalledWith(7, { publication: { status: 'PRIVATE', expectedVersion: 1 } }));
  expect(vi.mocked(adminProjectApi.update).mock.invocationCallOrder[0]).toBeLessThan(control.queueApply.mock.invocationCallOrder[0]!);
  expect(stored.publicationStatus).toBe('PRIVATE');
 });
 it('allows retrying publication without metadata changes', async () => {
  stored.publicationStatus = 'PRIVATE';
  mount(); await ready(); chooseVisibility('공개');
  vi.mocked(adminProjectApi.update).mockRejectedValueOnce(new Error('공개 처리 실패'));
  fireEvent.click(apply()); await screen.findByRole('alert');
  fireEvent.click(apply());
  await waitFor(() => expect(stored.publicationStatus).toBe('PUBLIC'));
 });
 it('edits existing links and explicitly clears all links without reviving legacy GitHub', async () => {
  stored = { ...stored, githubUrl: 'https://github.com/legacy', externalLinks: [{ label: '게임', url: 'https://example.com/old' }] };
  mount(); await ready();
  change('외부 링크 1 URL', 'https://example.com/new'); fireEvent.click(apply());
  await waitFor(() => expect(adminProjectApi.update).toHaveBeenCalledWith(7, { externalLinks: [{ label: '게임', url: 'https://example.com/new' }] }));
  await waitFor(() => expect(apply().disabled).toBe(true));
  await screen.findByText('적용되었습니다.');
  goTo(1); fireEvent.click(screen.getByRole('button', { name: '외부 링크 1 삭제' }));
  await waitFor(() => expect(apply().disabled).toBe(false)); fireEvent.click(apply());
  await waitFor(() => expect(adminProjectApi.update).toHaveBeenLastCalledWith(7, { externalLinks: [] }));
  await waitFor(() => expect(apply().disabled).toBe(true));
  expect((screen.getByLabelText('외부 링크 1 URL') as HTMLInputElement).value).toBe('');
 });

 it('initializes, changes, and explicitly clears execution requirements', async () => {
  stored = { ...stored, platforms: ['PC'], hardwareRequirements: 'VR 헤드셋' };
  mount(); await ready();
  expect((screen.getByLabelText('PC') as HTMLInputElement).checked).toBe(true);
  expect((screen.getByLabelText('필수 하드웨어') as HTMLTextAreaElement).value).toBe('VR 헤드셋');
  fireEvent.click(screen.getByLabelText('PC')); fireEvent.click(screen.getByLabelText('PC'));
  await waitFor(() => expect(apply().disabled).toBe(true));
  fireEvent.click(screen.getByLabelText('웹')); change('필수 하드웨어', '컨트롤러'); fireEvent.click(apply());
  await waitFor(() => expect(adminProjectApi.update).toHaveBeenLastCalledWith(7, { platforms: ['PC', 'WEB'], hardwareRequirements: '컨트롤러' }));
  await screen.findByText('적용되었습니다.');
  await waitFor(() => expect(apply().disabled).toBe(true));
  fireEvent.click(screen.getByLabelText('PC')); fireEvent.click(screen.getByLabelText('웹')); change('필수 하드웨어', '');
  await waitFor(() => expect(apply().disabled).toBe(false)); fireEvent.click(apply());
  await waitFor(() => expect(adminProjectApi.update).toHaveBeenLastCalledWith(7, { platforms: [], hardwareRequirements: '' }));
 });
 it('normalizes whitespace hardware without sending an empty metadata patch', async () => {
  mount(); await ready(); change('필수 하드웨어', '   '); fireEvent.click(apply());
  await screen.findByText('적용되었습니다.');
  expect(adminProjectApi.update).not.toHaveBeenCalled();
  expect((screen.getByLabelText('필수 하드웨어') as HTMLTextAreaElement).value).toBe('');
  expect(apply().disabled).toBe(true);
 });
 it('preserves untouched execution requirements refreshed in the background', async () => {
  stored = { ...stored, platforms: ['WEB', 'PC'] };
  mount(); await ready();
  fireEvent.click(screen.getByLabelText('PC')); fireEvent.click(screen.getByLabelText('PC'));
  await waitFor(() => expect(apply().disabled).toBe(true));
  change('작품명 *', '제목만 변경');
  stored = { ...stored, platforms: ['WEB'], hardwareRequirements: '새 하드웨어' };
  await act(async () => { await client.invalidateQueries({ queryKey: queryKeys.adminProject(7) }); });
  fireEvent.click(apply());
  await waitFor(() => expect(adminProjectApi.update).toHaveBeenCalledWith(7, { title: '제목만 변경' }));
  expect(stored.platforms).toEqual(['WEB']); expect(stored.hardwareRequirements).toBe('새 하드웨어');
 });
 it('disables publication selection and saving when modification is closed', async () => {
  control.role = 'USER'; stored.canEdit = false; stored.canChangeVisibility = false;
  mount(); await ready();
  expect((screen.getByRole('combobox', { name: '공개 여부' }) as HTMLSelectElement).disabled).toBe(true);
  expect(apply().disabled).toBe(true);
 });
	it('disables after toggles and text edits are reverted, preserving draft across background refetch', async () => {
		mount(); await ready(); chooseVisibility('비공개'); chooseVisibility('공개');
		expect(apply().disabled).toBe(true); change('작품명 *', '초안');
		stored = { ...stored, title: '서버 갱신', description: '외부 설명' };
		await act(async () => { await client.invalidateQueries({ queryKey: queryKeys.adminProject(7) }); });
		expect((screen.getByLabelText('작품명 *') as HTMLInputElement).value).toBe('초안');
		change('작품명 *', '기존 제목'); await waitFor(() => expect(apply().disabled).toBe(true));
		change('작품명 *', '최종 제목'); fireEvent.click(apply());
		await waitFor(() => expect(adminProjectApi.update).toHaveBeenCalledWith(7, { title: '최종 제목' }));
		await waitFor(() => expect(apply().disabled).toBe(true));
		expect(stored.description).toBe('외부 설명');
	});
	it('retains failed draft and retries without repeating successful member additions', async () => {
		vi.mocked(adminProjectApi.update).mockRejectedValueOnce(new Error('저장 실패'));
		mount(); await ready(); change('작품명 *', '초안'); goTo(1); fireEvent.click(screen.getByRole('button', { name: '＋ 학생 추가' }));
		change('참여 학생 2 이름', '새 학생'); change('참여 학생 2 학번', '20260002');
		expect(adminMemberApi.add).not.toHaveBeenCalled(); fireEvent.click(apply());
		await screen.findByRole('alert'); expect(adminMemberApi.add).toHaveBeenCalledOnce();
		expect((screen.getByLabelText('작품명 *') as HTMLInputElement).value).toBe('초안');
		await waitFor(() => expect(apply().disabled).toBe(false)); fireEvent.click(apply());
		await waitFor(() => expect(adminProjectApi.update).toHaveBeenCalledTimes(2));
		await waitFor(() => expect(apply().disabled).toBe(true)); expect(adminMemberApi.add).toHaveBeenCalledOnce();
	});
	it('validates every metadata field and members before any operation', async () => {
		mount(); await ready(); change('작품명 *', ''); change('한 줄 소개 공개 시 필수', 'x'.repeat(301)); change('상세 설명 선택', 'x'.repeat(5001)); change('오프셋(작을수록 상단에 표시)', '-1');
		expect(apply().disabled).toBe(true); fireEvent.submit(document.getElementById('project-edit-7')!); await screen.findByText('제목을 입력하세요');
		expect(screen.getByLabelText('한 줄 소개 공개 시 필수').parentElement?.querySelector('.field-error')).toBeTruthy();
		expect(screen.getByLabelText('상세 설명 선택').parentElement?.querySelector('.field-error')).toBeTruthy();
		expect(screen.getByLabelText('오프셋(작을수록 상단에 표시)').parentElement?.querySelector('.field-error')).toBeTruthy();
		expect(control.queueApply).not.toHaveBeenCalled(); expect(adminProjectApi.update).not.toHaveBeenCalled();
		change('작품명 *', '제목'); change('한 줄 소개 공개 시 필수', ''); change('상세 설명 선택', ''); change('오프셋(작을수록 상단에 표시)', '0'); change('참여 학생 1 이름', '');
		expect(apply().disabled).toBe(true); fireEvent.submit(document.getElementById('project-edit-7')!); await screen.findByText(/참여 학생 1: 이름/);
		expect(adminMemberApi.update).not.toHaveBeenCalled(); expect(control.queueApply).not.toHaveBeenCalled();
	});
	it.each(['USER', 'DRAFT'])('omits publication status from editing for %s and omits unchanged status', async (mode) => {
		if (mode === 'USER') control.role = 'USER'; else stored.status = 'DRAFT';
		mount(); await ready(); expect(screen.queryByRole('switch', { name: '작품 보관' })).toBeNull();
		change('작품명 *', '제목'); fireEvent.click(apply()); await waitFor(() => expect(adminProjectApi.update).toHaveBeenCalledOnce());
		expect(vi.mocked(adminProjectApi.update).mock.calls[0][1]).not.toHaveProperty('status');
	});
	it('locks metadata, members, and apply while pending and runs publication after domains', async () => {
		let finish!: () => void; control.queueApply.mockImplementationOnce(() => new Promise<void>((resolve) => { finish = resolve; }));
		mount(); await ready(); chooseVisibility('비공개'); fireEvent.click(apply());
		await screen.findByRole('button', { name: '적용 중…' });
  expect(screen.queryByRole('dialog')).toBeNull();
        expect((screen.getByRole('button', { name: '적용 중…' }) as HTMLButtonElement).disabled).toBe(true);
		expect(screen.queryByRole('switch', { name: '작품 보관' })).toBeNull();
		expect(screen.getByLabelText('작품명 *').closest('fieldset')?.disabled).toBe(true);
		expect(screen.getByLabelText('필수 하드웨어').closest('fieldset')?.disabled).toBe(true);
		expect(screen.getByLabelText('참여 학생 1 이름').closest('fieldset')?.disabled).toBe(true);
		expect(control.lock).toHaveBeenCalledWith(true); expect(stored.publicationStatus).toBe('PRIVATE');
		await act(async () => finish()); await waitFor(() => expect(apply().disabled).toBe(true)); expect(control.lock).toHaveBeenLastCalledWith(false);
	});
	it('blocks queued file validation before member or metadata writes', async () => {
		control.queueError = '파일 확인'; mount(); await ready(); change('작품명 *', '제목'); expect(apply().disabled).toBe(true); fireEvent.submit(document.getElementById('project-edit-7')!);
		await screen.findAllByRole('alert'); expect(control.queueApply).not.toHaveBeenCalled(); expect(adminProjectApi.update).not.toHaveBeenCalled();
	});
});
