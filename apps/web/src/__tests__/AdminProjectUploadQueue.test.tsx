/* @vitest-environment jsdom */
import { resetDirectUploadTasksForTests } from '../lib/upload/directUploadTask';
afterEach(resetDirectUploadTasksForTests);

import { within, act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import type { AdminProjectDetail } from '@pcu/contracts';
import {
	AdminProjectAssetManager,
	AdminProjectUploadProgress,
	AdminProjectPosterUpload,
	AdminProjectUploadProvider,
	useAdminProjectUploadQueue,
} from '../features/admin/projects/AdminProjectAssetManager';
import { adminAssetApi, adminProjectApi, publicApi } from '../lib/api';
import { userProjectApi } from '../lib/api/me';
import { getClientUploadLimits } from '../lib/upload-limits';
import {
	classifyProjectFile,
	uploadQueueIssues,
	type UploadEntry,
} from '../lib/upload/project-files';
const api = vi.hoisted(() => ({
	uploadDirectAssetFile: vi.fn(),
	waitForDirectAssetReady: vi.fn(),
	getDirectAssetUploadStatus: vi.fn(),
	cancelDirectAssetUploadSession: vi.fn(),
}));
vi.mock('../lib/api/game-upload', () => api);
const viewer = vi.hoisted(() => ({ role: 'ADMIN' }));
vi.mock('../features/auth', () => ({ useMe: () => ({ user: { id: 3, role: viewer.role } }) }));
const project: AdminProjectDetail = {
	visibility: 'PUBLIC', exhibitionVisibility: 'PUBLIC', canChangeVisibility: false,
	id: 7,
	title: '작품',
	slug: 'project',
	year: 2026,
	platforms: [],
	isIncomplete: false,
	video: null,
	videos: [],
	status: 'PUBLISHED',
	sortOrder: 0,
	members: [],
	assets: [
		{ id: 11, kind: 'VIDEO', url: '/asset/11', originalName: 'existing.mp4', size: 1024, videoSortOrder: 0 },
	],
};
const limits = getClientUploadLimits('ADMIN');
function ApplyControl() {
	const queue = useAdminProjectUploadQueue();
	return <><button onClick={() => void queue.applyChanges().catch(() => {})}>적용</button>
		<button onClick={queue.cancelAll}>전체 취소</button><span data-testid="dirty">{String(queue.hasChanges)}</span><span data-testid="applying">{String(queue.isApplying)}</span></>;
}
function apply() { fireEvent.click(screen.getByRole('button', { name: '적용' })); }
function setup(enabled = true, detail = project, studio = false) {
	const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
	return {
		client,
		...render(
			<QueryClientProvider client={client}>
				<AdminProjectUploadProvider project={detail} projectId={7} limits={limits} canEditContent={enabled}>
					<ApplyControl />
					<AdminProjectPosterUpload project={detail} canEditContent={enabled} studio={studio} />
					<AdminProjectAssetManager canEditContent={enabled} studio={studio} />{!studio && <AdminProjectUploadProgress />}
				</AdminProjectUploadProvider>
			</QueryClientProvider>,
		),
	};
}
function drop(files: File[], poster = false) {
	fireEvent.drop(
		screen.getByRole('button', { name: poster ? '포스터 파일 선택' : '게임·미디어·자료 선택' }).parentElement!,
		{ dataTransfer: { files, types: ['Files'] } },
	);
}
const file = (name: string, type = '') => new File(['x'], name, { type });
beforeEach(() => {
	viewer.role = 'ADMIN';
 vi.spyOn(adminProjectApi, 'getDetail').mockResolvedValue(project);
	vi.spyOn(publicApi, 'getUploadConfig').mockResolvedValue({
		materialMaxCount: 3,
		materialMaxBytes: 1024,
	} as Awaited<ReturnType<typeof publicApi.getUploadConfig>>);
	api.uploadDirectAssetFile.mockImplementation(() => new Promise(() => {}));
});
afterEach(() => {
	cleanup();
	vi.restoreAllMocks();
	vi.resetAllMocks();
	sessionStorage.clear();
});
it.each([
	['GAME', 'game.zip', false],
	['VIDEO', 'video.mp4', false],
	['POSTER', 'poster.png', true],
] as const)('binds a draft %s retry to its submission item', async (kind, name, poster) => {
	const binding = { id: 'submission-item', clientToken: 'a'.repeat(32) };
	vi.spyOn(adminProjectApi, 'getSubmission').mockResolvedValue({
		submissionId: 'submission', projectId: 7, projectStatus: 'DRAFT', state: 'PENDING',
		items: [{ ...binding, kind, slot: kind.toLowerCase(), required: true, state: 'FAILED' }],
	});
	api.uploadDirectAssetFile.mockResolvedValue({ status: 'READY', sessionId: 'retry' });
	setup(true, { ...project, status: 'DRAFT' });
	drop([file(name)], poster);
	if (kind === 'GAME') fireEvent.click(screen.getByRole('button', { name: '게임' }));
	apply();
	await waitFor(() => expect(api.uploadDirectAssetFile).toHaveBeenCalledOnce());
	expect(api.uploadDirectAssetFile.mock.calls[0]![4]).toMatchObject({ submissionItem: binding });
	await waitFor(() => expect(screen.getByTestId('dirty').textContent).toBe('false'));
});

it('does not send an unbound upload when draft status cannot be loaded', async () => {
	vi.spyOn(adminProjectApi, 'getSubmission').mockRejectedValue(new Error('offline'));
	setup(true, { ...project, status: 'DRAFT' });
	drop([file('poster.png')], true);
	apply();
	await waitFor(() => expect(adminProjectApi.getSubmission).toHaveBeenCalledOnce());
	await waitFor(() => expect(screen.getByTestId('applying').textContent).toBe('false'));
	expect(api.uploadDirectAssetFile).not.toHaveBeenCalled();
	expect(screen.getByTestId('dirty').textContent).toBe('true');
});
it('clears the draft binding when uploading again after publication', async () => {
	vi.spyOn(adminProjectApi, 'getSubmission').mockResolvedValue({
		submissionId: 'submission', projectId: 7, projectStatus: 'DRAFT', state: 'PENDING',
		items: [{ id: 'item', clientToken: 'a'.repeat(32), kind: 'IMAGE', slot: 'image:0', required: true, state: 'EXPECTED' }],
	});
	api.uploadDirectAssetFile.mockResolvedValue({ status: 'READY', sessionId: 'ready' });
	const { client, rerender } = setup(true, { ...project, status: 'DRAFT' });
	drop([file('first.png')]);
	apply();
	await waitFor(() => expect(screen.getByTestId('dirty').textContent).toBe('false'));
	rerender(<QueryClientProvider client={client}>
		<AdminProjectUploadProvider project={project} projectId={7} limits={limits} canEditContent>
			<ApplyControl />
			<AdminProjectPosterUpload project={project} canEditContent />
			<AdminProjectAssetManager canEditContent /><AdminProjectUploadProgress />
		</AdminProjectUploadProvider>
	</QueryClientProvider>);
	drop([file('second.png')]);
	apply();
	await waitFor(() => expect(api.uploadDirectAssetFile).toHaveBeenCalledTimes(2));
	expect(api.uploadDirectAssetFile.mock.calls[0]![4].submissionItem).toBeDefined();
	expect(api.uploadDirectAssetFile.mock.calls[1]![4].submissionItem).toBeUndefined();
	await waitFor(() => expect(screen.getByTestId('dirty').textContent).toBe('false'));
});
it.each([
	['A.JPG', '', 'IMAGE'],
	['A.WebP', '', 'IMAGE'],
	['blob', 'image/png', 'IMAGE'],
	['a.MOV', '', 'VIDEO'],
	['a.webm', '', 'VIDEO'],
	['a.PDF', '', 'DOCUMENT'],
	['a.docx', '', 'DOCUMENT'],
	['a', 'text/plain', 'DOCUMENT'],
	['a.XLSX', '', 'DOCUMENT'],
	['a.bin', '', 'ATTACHMENT'],
	['a.gif', '', 'ATTACHMENT'],
	['a.ZIP', '', 'ZIP'],
])('classifies %s with MIME %s as %s', (name, type, kind) =>
	expect(classifyProjectFile(file(name, type), 'files')).toBe(kind),
);
it('classifies PDF by destination and rejects unsupported posters', () => {
	expect(classifyProjectFile(file('a.pdf'), 'poster')).toBe('POSTER');
	expect(classifyProjectFile(file('a.gif'), 'poster')).toBeNull();
});
it('reserves counts across stored and queued files and enforces bytes', () => {
	const entries: UploadEntry[] = ['a.mp4', 'b.mp4', 'c.mp4', 'd.mp4', 'e.mp4'].map((name, id) => ({
		id, uploadId: String(id),
		file: file(name),
		kind: 'VIDEO',
		zone: 'files',
		status: 'pending',
	}));
	expect(uploadQueueIssues(entries, project, limits).get(4)).toMatch(/최대 5개/);
	const materials: UploadEntry[] = ['a.pdf', 'a.bin', 'b.pdf', 'b.bin'].map((name, id) => ({
		id, uploadId: String(id),
		file: file(name),
		kind: id % 2 ? 'ATTACHMENT' : 'DOCUMENT',
		zone: 'files',
		status: 'pending',
	}));
	expect(uploadQueueIssues(materials, project, limits, { maxCount: 3, maxBytes: 1 }).get(3)).toMatch(
		/최대 3개/,
	);
	expect(uploadQueueIssues(materials, project, limits, { maxCount: 3, maxBytes: 0 }).get(0)).toMatch(
		/파일당 최대/,
	);
});
it('shows stored files but denies changes without permission', () => {
	setup(false);
	expect(screen.queryByText('등록된 자산')).toBeNull();
	expect(screen.getByText('existing.mp4')).toBeTruthy();
	for (const name of ['삭제', '메인으로 지정', '포스터로 지정', '위로', '아래로'])
		expect(screen.queryByRole('button', { name })).toBeNull();
	expect((screen.getByRole('button', { name: '게임·미디어·자료 선택' }) as HTMLButtonElement).disabled).toBe(true);
	drop([file('a.jpg')]);
	expect(api.uploadDirectAssetFile).not.toHaveBeenCalled();
});
it('rejects multiple posters and accepts PDF on the whole preview', async () => {
	setup();
	drop([file('a.jpg'), file('b.jpg')], true);
	expect(screen.getByRole('alert').textContent).toMatch(/한 개/);
	expect(api.uploadDirectAssetFile).not.toHaveBeenCalled();
	drop([file('a.pdf')], true);
	expect(api.uploadDirectAssetFile).not.toHaveBeenCalled();
	apply();
	await waitFor(() => expect(api.uploadDirectAssetFile).toHaveBeenCalledOnce());
	expect(api.uploadDirectAssetFile.mock.calls[0]![2]).toBe('POSTER');
});
it('stages mixed files, validates ZIP before any writes, and uploads sequentially on Apply', async () => {
	const resolvers: Array<(value: unknown) => void> = [];
	api.uploadDirectAssetFile.mockImplementation(() => new Promise((resolve) => resolvers.push(resolve)));
	setup();
	drop([file('a.jpg'), file('game.zip'), file('b.mp4')]);
	expect(screen.getByTestId('dirty').textContent).toBe('true');
	apply();
	expect(api.uploadDirectAssetFile).not.toHaveBeenCalled();
	fireEvent.click(screen.getByRole('button', { name: '게임' }));
	apply();
	await waitFor(() => expect(api.uploadDirectAssetFile).toHaveBeenCalledTimes(1));
	await act(async () => resolvers[0]!({ status: 'READY', sessionId: 'one' }));
	await waitFor(() => expect(api.uploadDirectAssetFile).toHaveBeenCalledTimes(2));
	expect(api.uploadDirectAssetFile.mock.calls[1]![1].name).toBe('game.zip');
	await act(async () => resolvers[1]!({ status: 'READY', sessionId: 'two' }));
	await waitFor(() => expect(api.uploadDirectAssetFile).toHaveBeenCalledTimes(3));
	await act(async () => resolvers[2]!({ status: 'READY', sessionId: 'three' }));
	await waitFor(() => expect(screen.getByTestId('dirty').textContent).toBe('false'));
});
it('blocks all uploads on missing material config and retries settings', async () => {
	vi.mocked(publicApi.getUploadConfig).mockRejectedValueOnce(new Error('offline'));
	setup();
	drop([file('a.pdf'), file('b.mp4')]);
	apply();
	expect(api.uploadDirectAssetFile).not.toHaveBeenCalled();
	await waitFor(() => expect((screen.getByRole('button', { name: '설정 재시도' }) as HTMLButtonElement).disabled).toBe(false));
	fireEvent.click(screen.getByRole('button', { name: '설정 재시도' }));
	await waitFor(() => expect(publicApi.getUploadConfig).toHaveBeenCalledTimes(2));
	await waitFor(() => expect(screen.queryByText('자료 업로드 설정을 불러오는 중입니다.')).toBeNull());
	apply();
	await waitFor(() => expect(api.uploadDirectAssetFile).toHaveBeenCalledOnce());
});
it('retries failed upload from Apply and does not repeat completed transfers', async () => {
	api.uploadDirectAssetFile.mockResolvedValueOnce({ status: 'READY', sessionId: 'one' })
		.mockRejectedValueOnce(new Error('전송 실패'))
		.mockResolvedValueOnce({ status: 'READY', sessionId: 'two' });
	setup();
	drop([file('a.jpg'), file('b.mp4')]);
	apply();
	await screen.findByRole('button', { name: /재시도$/ });
	await waitFor(() => expect(screen.getByTestId('applying').textContent).toBe('false'));
	expect(api.uploadDirectAssetFile).toHaveBeenCalledTimes(2);
	apply();
	await waitFor(() => expect(screen.getByTestId('dirty').textContent).toBe('false'));
	expect(api.uploadDirectAssetFile).toHaveBeenCalledTimes(3);
	expect(api.uploadDirectAssetFile.mock.calls[2]![1].name).toBe('b.mp4');
});
it('cancellation and deletion undo return to clean without API writes', () => {
	const remove = vi.spyOn(adminAssetApi, 'remove').mockResolvedValue();
	setup();
	drop([file('a.jpg')]);
	fireEvent.click(screen.getByRole('button', { name: '취소' }));
	expect(screen.getByTestId('dirty').textContent).toBe('false');
	fireEvent.click(screen.getByRole('button', { name: '삭제' }));
	expect(screen.getByTestId('dirty').textContent).toBe('true');
	expect(remove).not.toHaveBeenCalled();
	fireEvent.click(screen.getByRole('button', { name: '삭제 취소' }));
	expect(screen.getByTestId('dirty').textContent).toBe('false');
});
it('preserves stored files until replacement uploads succeed and does not repeat completed uploads', async () => {
	const remove = vi.spyOn(adminAssetApi, 'remove').mockResolvedValue();
	api.uploadDirectAssetFile.mockRejectedValueOnce(new Error('실패')).mockResolvedValueOnce({ status: 'READY', sessionId: 'one' });
	setup();
	fireEvent.click(screen.getByRole('button', { name: '삭제' }));
	drop([file('a.jpg')]);
	expect(remove).not.toHaveBeenCalled();
	apply();
	await screen.findByRole('button', { name: /재시도$/ });
	// The widget error renders before the parent Apply promise finishes.
	// Production disables Apply until that promise settles; wait for the same boundary.
	await waitFor(() => expect(screen.getByTestId('applying').textContent).toBe('false'));
	expect(remove).not.toHaveBeenCalled();
	apply();
	await waitFor(() => expect(screen.getByTestId('dirty').textContent).toBe('false'));
	expect(remove).toHaveBeenCalledOnce();
	expect(api.uploadDirectAssetFile).toHaveBeenCalledTimes(2);
});
it('highlights both drop areas when a file enters the window, emphasizes its target, and resets on leave', () => {
	const { container } = setup();
	const dataTransfer = { types: ['Files'], files: [file('a.jpg')] };
	fireEvent.dragEnter(document.body, { dataTransfer });
	expect(container.querySelectorAll('.is-file-dragging')).toHaveLength(2);
	const zone = container.querySelector('.project-upload-drop--files')!;
	fireEvent.dragEnter(zone, { dataTransfer });
	expect(zone.classList.contains('is-drag-over')).toBe(true);
	expect(screen.getByText('여기에 놓으세요')).toBeTruthy();
	fireEvent.dragLeave(zone, { dataTransfer });
	expect(zone.classList.contains('is-drag-over')).toBe(false);
	fireEvent.dragLeave(document.body, { dataTransfer });
	expect(container.querySelectorAll('.is-file-dragging')).toHaveLength(0);
	fireEvent.dragEnter(document.body, { dataTransfer: { types: ['text/plain'] } });
	expect(container.querySelectorAll('.is-file-dragging')).toHaveLength(0);
});
it('does not advance while server cancellation is pending', async () => {
	let confirm!: () => void;
	api.cancelDirectAssetUploadSession.mockImplementation(
		() =>
			new Promise<void>((resolve) => {
				confirm = resolve;
			}),
	);
	api.uploadDirectAssetFile.mockImplementation((_owner, _file, _kind, _progress, options) => {
		options.onSession({
			sessionId: 'active-session',
			owner: { type: 'PROJECT', id: 7 },
			kind: 'IMAGE',
			generation: 1,
		});
		return new Promise((_resolve, reject) =>
			options.signal.addEventListener('abort', () => reject(new DOMException('Aborted', 'AbortError'))),
		);
	});
	setup();
	drop([file('a.jpg'), file('b.mp4')]);
	apply();
	await waitFor(() => expect(api.uploadDirectAssetFile).toHaveBeenCalledOnce());
	fireEvent.click(within(screen.getByRole('list', { name: '변경 파일 업로드 진행' })).getAllByRole('button', { name: / 취소$/ })[0]!);
	await waitFor(() => expect(api.cancelDirectAssetUploadSession).toHaveBeenCalledOnce());
	expect(api.uploadDirectAssetFile).toHaveBeenCalledOnce();
	await act(async () => confirm());
	await waitFor(() => expect(api.uploadDirectAssetFile).toHaveBeenCalledTimes(2));
	expect(screen.getByText('취소 완료')).toBeTruthy();
});

it('does not repeat a completed upload after canonical refresh fails', async () => {
	let finishFirst!: (value: unknown) => void;
	api.uploadDirectAssetFile.mockImplementationOnce(() => new Promise((resolve) => { finishFirst = resolve; }));
	const { client } = setup();
	drop([file('first.png'), file('second.png')]);
	apply();
	await waitFor(() => expect(api.uploadDirectAssetFile).toHaveBeenCalledOnce());
	const refresh = vi.spyOn(client, 'invalidateQueries').mockRejectedValue(new Error('offline'));
	await act(async () => finishFirst({ status: 'READY', sessionId: 'first' }));
	await waitFor(() => expect(screen.getByText('업로드 완료')).toBeTruthy());
	await waitFor(() => expect(api.uploadDirectAssetFile).toHaveBeenCalledTimes(2));
	refresh.mockResolvedValue();
	expect(api.uploadDirectAssetFile.mock.calls[1]![1].name).toBe('second.png');
});

it('counts staged video removals before validating capacity', async () => {
	const full = { ...project, assets: Array.from({ length: 5 }, (_, index) => ({ ...project.assets[0]!, id: 11 + index, originalName: `stored-${index}.mp4` })) };
	const remove = vi.spyOn(adminAssetApi, 'remove').mockResolvedValue();
	setup(true, full);
	drop([file('replacement.mp4')]);
	apply();
	expect(api.uploadDirectAssetFile).not.toHaveBeenCalled();
	fireEvent.click(screen.getAllByRole('button', { name: '삭제' })[0]!);
	apply();
	await waitFor(() => expect(api.uploadDirectAssetFile).toHaveBeenCalledOnce());
	expect(remove).not.toHaveBeenCalled();
});
it('stages stored poster and WebGL deletion until Apply', async () => {
	const remove = vi.spyOn(adminAssetApi, 'remove').mockResolvedValue();
	const webgl = vi.spyOn(adminProjectApi, 'deleteWebgl').mockResolvedValue();
	setup(true, { ...project, posterAssetId: 11, webglDeployment: { id: 'old', url: '/play', createdAt: '2026-01-01' } });
	for (const button of screen.getAllByRole('button', { name: '삭제' })) fireEvent.click(button);
	expect(remove).not.toHaveBeenCalled();
	expect(webgl).not.toHaveBeenCalled();
	apply();
	await waitFor(() => expect(screen.getByTestId('dirty').textContent).toBe('false'));
	expect(remove).toHaveBeenCalledExactlyOnceWith(11);
	expect(webgl).toHaveBeenCalledExactlyOnceWith(7);
});
it('keeps Apply dirty for refresh when a failed widget completes through its own retry', async () => {
	api.uploadDirectAssetFile.mockRejectedValueOnce(new Error('실패')).mockResolvedValueOnce({ status: 'READY', sessionId: 'one' });
	const { client } = setup();
	drop([file('a.jpg')]);
	apply();
	fireEvent.click(await screen.findByRole('button', { name: /재시도$/ }));
	await screen.findByText('업로드 완료');
	expect(screen.getByTestId('dirty').textContent).toBe('true');
	const refresh = vi.spyOn(client, 'invalidateQueries');
	apply();
	await waitFor(() => expect(screen.getByTestId('dirty').textContent).toBe('false'));
	expect(refresh).toHaveBeenCalled();
	expect(api.uploadDirectAssetFile).toHaveBeenCalledTimes(2);
});

it.each(['complete', 'cancel', 'fail'] as const)('preserves stored files until replacement outcome %s is known', async outcome => {
 let finish!: (value: unknown) => void;
 let fail!: (error: Error) => void;
 api.uploadDirectAssetFile.mockImplementationOnce((_owner, _file, _kind, _progress, options) => new Promise((resolve, reject) => {
  finish = resolve; fail = reject; options.signal.addEventListener('abort', () => reject(new DOMException('Aborted', 'AbortError')));
 }));
 const remove = vi.spyOn(adminAssetApi, 'remove').mockResolvedValue();
 setup(); fireEvent.click(screen.getByRole('button', { name: '삭제' })); drop([file('replacement.jpg')]); apply();
 await waitFor(() => expect(api.uploadDirectAssetFile).toHaveBeenCalledOnce()); expect(remove).not.toHaveBeenCalled();
 if (outcome === 'complete') {
  await act(async () => finish({ status: 'READY', sessionId: 'ready' }));
  await waitFor(() => expect(remove).toHaveBeenCalledExactlyOnceWith(11));
 } else {
  if (outcome === 'fail') await act(async () => fail(new Error('failed')));
  else fireEvent.click(within(screen.getByRole('list', { name: '변경 파일 업로드 진행' })).getAllByRole('button', { name: / 취소$/ })[0]!);
  await waitFor(() => expect(screen.getByTestId('applying').textContent).toBe('false'));
  expect(remove).not.toHaveBeenCalled();
 }
});

it('binds student draft retries through the user submission endpoint', async () => {
  viewer.role = 'USER';
  const binding = { id: 'student-item', clientToken: 'b'.repeat(32) };
  const read = vi.spyOn(userProjectApi, 'getSubmission').mockResolvedValue({ submissionId: 'submission', projectId: 7, projectStatus: 'DRAFT', state: 'PENDING', items: [{ ...binding, kind: 'POSTER', slot: 'poster', required: true, state: 'FAILED' }] });
  const admin = vi.spyOn(adminProjectApi, 'getSubmission');
  api.uploadDirectAssetFile.mockResolvedValue({ status: 'READY', sessionId: 'student-retry' });
  setup(true, { ...project, status: 'DRAFT' }); drop([file('poster.png')], true); apply();
  await waitFor(() => expect(api.uploadDirectAssetFile).toHaveBeenCalledOnce());
  expect(read).toHaveBeenCalledWith(7); expect(admin).not.toHaveBeenCalled(); expect(api.uploadDirectAssetFile.mock.calls[0]![4]).toMatchObject({ submissionItem: binding });
});


it('stages the same ZIP as native, WebGL and attachment in separate studio areas, preserving a build on invalid replacement', async () => {
 setup(true, project, true);
 await waitFor(() => expect(publicApi.getUploadConfig).toHaveBeenCalled());
 const choose = (label: string, files: File[]) => { fireEvent.click(screen.getByRole('tab', { name: new RegExp(`^${label.replace(' 파일 선택', '')}`) })); fireEvent.change(screen.getByLabelText(label, { selector: 'input' }), { target: { files } }); };
 const zip = file('same.zip');
 choose('네이티브 파일 선택', [zip]);
 choose('웹 빌드 파일 선택', [zip]);
 choose('기타 자료 파일 선택', [zip]);
 expect(api.uploadDirectAssetFile).not.toHaveBeenCalled();
 choose('네이티브 파일 선택', [file('invalid.png')]);
 expect(screen.getByRole('alert').textContent).toContain('ZIP');
 expect(within(document.querySelector('.material-manager') as HTMLElement).getAllByText('same.zip', { selector: 'strong' })).toHaveLength(3);
 choose('네이티브 파일 선택', [file('a.zip'), file('b.zip')]);
 expect(within(document.querySelector('.material-manager') as HTMLElement).getAllByText('same.zip', { selector: 'strong' })).toHaveLength(3);
 choose('네이티브 파일 선택', [file('replacement.zip')]);
 expect(within(document.querySelector('.material-manager') as HTMLElement).getAllByText('same.zip', { selector: 'strong' })).toHaveLength(2);
 expect(api.uploadDirectAssetFile).not.toHaveBeenCalled();
 api.uploadDirectAssetFile.mockResolvedValue({ status: 'READY', sessionId: 'ready' });
 apply();
 await waitFor(() => expect(api.uploadDirectAssetFile).toHaveBeenCalledTimes(3));
 expect(api.uploadDirectAssetFile.mock.calls.map(call => call[2])).toEqual(expect.arrayContaining(['GAME', 'WEBGL', 'ATTACHMENT']));
});

it('cancels the entire queue only after the active server cancellation is confirmed', async () => {
 let confirm!: () => void;
 api.cancelDirectAssetUploadSession.mockImplementation(() => new Promise<void>(resolve => { confirm = resolve; }));
 api.uploadDirectAssetFile.mockImplementation((_owner, _file, _kind, _progress, options) => {
  options.onSession({ sessionId: 'cancel-all-session', owner: { type: 'PROJECT', id: 7 }, kind: 'IMAGE', generation: 1 });
  return new Promise((_resolve, reject) => options.signal.addEventListener('abort', () => reject(new DOMException('Aborted', 'AbortError'))));
 });
 setup(); drop([file('first.jpg'), file('pending.mp4')]); apply();
 await waitFor(() => expect(api.uploadDirectAssetFile).toHaveBeenCalledOnce());
 fireEvent.click(screen.getByRole('button', { name: '전체 취소' }));
 await waitFor(() => expect(api.cancelDirectAssetUploadSession).toHaveBeenCalledOnce());
 expect(screen.getByTestId('applying').textContent).toBe('true');
 expect(api.uploadDirectAssetFile).toHaveBeenCalledOnce();
 await act(async () => confirm());
 await waitFor(() => expect(screen.getByTestId('applying').textContent).toBe('false'));
 expect(screen.getByTestId('dirty').textContent).toBe('true');
 expect(screen.getAllByText('취소 완료')).toHaveLength(2);
 expect(api.uploadDirectAssetFile).toHaveBeenCalledOnce();
});

it('restores editor row IDs after remount and requests the missing original File on that row', async () => {
 api.uploadDirectAssetFile.mockRejectedValueOnce(new Error('offline')).mockResolvedValueOnce({ status: 'READY', sessionId: 'retried', generation: 1 });
 const view = setup(); drop([file('resume.png')]); apply();
 await screen.findByRole('button', { name: 'resume.png 재시도' });
 const id = document.querySelector('.upload-file-row')!.getAttribute('data-file-id');
 view.unmount(); resetDirectUploadTasksForTests();
 setup(); apply();
 const chooser = await screen.findByLabelText('resume.png 원본 파일 선택');
 expect((chooser as HTMLInputElement).hidden).toBe(true);
 const openPicker = vi.spyOn(chooser as HTMLInputElement, 'click');
 fireEvent.click(screen.getByRole('button', { name: 'resume.png 원본 선택' }));
 expect(openPicker).toHaveBeenCalledOnce();
 expect(document.querySelector('.upload-file-row')!.getAttribute('data-file-id')).toBe(id);
 expect(api.uploadDirectAssetFile).toHaveBeenCalledOnce();
 fireEvent.change(chooser, { target: { files: [file('wrong.png')] } });
 await screen.findByText('동일한 원본 파일을 선택해 주세요.'); expect(api.uploadDirectAssetFile).toHaveBeenCalledOnce();
 fireEvent.change(screen.getByLabelText('resume.png 원본 파일 선택'), { target: { files: [file('resume.png')] } });
 await waitFor(() => expect(api.uploadDirectAssetFile).toHaveBeenCalledTimes(2));
 await screen.findByText('업로드 완료');
});

it('restores confirmed cancelled and completed row counts from durable outcomes', async () => {
 const stored = [
  { id: 1, uploadId: 'ready-id', kind: 'IMAGE', zone: 'files', status: 'pending', file: { name: 'ready.png', size: 1, type: 'image/png' } },
  { id: 2, uploadId: 'cancelled-id', kind: 'IMAGE', zone: 'files', status: 'pending', file: { name: 'cancelled.png', size: 1, type: 'image/png' } },
 ];
 sessionStorage.setItem('pcu.edit-upload-files:3:7', JSON.stringify(stored));
 sessionStorage.setItem('pcu.file-upload:3:PROJECT:7:IMAGE:ready-id:outcome', 'ready');
 sessionStorage.setItem('pcu.file-upload:3:PROJECT:7:IMAGE:cancelled-id:outcome', 'cancelled');
 setup();
 await screen.findByText('업로드 완료'); expect(screen.getByText('취소 완료')).toBeTruthy();
 apply(); await waitFor(() => expect(screen.getByTestId('applying').textContent).toBe('false'));
 expect(api.uploadDirectAssetFile).not.toHaveBeenCalled(); expect(screen.getByTestId('dirty').textContent).toBe('true');
});

it.each(['USER', 'ADMIN'])('%s studio keeps tasks live across tabs and exposes failure without changing the active tab', async role => {
 viewer.role = role;
 let fail!: (error: Error) => void;
 api.uploadDirectAssetFile.mockImplementationOnce(() => new Promise((_resolve, reject) => { fail = reject; }));
 const { container } = setup(true, project, true);
 fireEvent.click(screen.getByRole('tab', { name: /^네이티브/ }));
 fireEvent.change(screen.getByLabelText('네이티브 파일 선택', { selector: 'input' }), { target: { files: [file('live.zip')] } });
 expect(api.uploadDirectAssetFile).not.toHaveBeenCalled();
 apply();
 await waitFor(() => expect(api.uploadDirectAssetFile).toHaveBeenCalledOnce());
 fireEvent.click(screen.getByRole('tab', { name: /^웹 빌드/ }));
 expect((screen.getByRole('button', { name: '웹 빌드 파일 선택' }) as HTMLButtonElement).disabled).toBe(true);
 await act(async () => fail(new Error('업로드 실패 원인')));
 await screen.findByRole('button', { name: '실패 파일 보기' });
 expect(screen.getByRole('tab', { name: /^웹 빌드/ }).getAttribute('aria-selected')).toBe('true');
 fireEvent.click(screen.getByRole('button', { name: '실패 파일 보기' }));
 expect(screen.getByRole('tab', { name: /^네이티브/ }).getAttribute('aria-selected')).toBe('true');
 expect(container.querySelectorAll('[data-file-id]')).toHaveLength(1);
 expect(screen.queryByRole('dialog')).toBeNull();
 fireEvent.click(screen.getByRole('button', { name: 'live.zip 재시도' }));
 await waitFor(() => expect(api.uploadDirectAssetFile).toHaveBeenCalledTimes(2));
 expect((screen.getByRole('button', { name: '네이티브 파일 선택' }) as HTMLButtonElement).disabled).toBe(true);
});
it('studio stages removal and undo in the menu without calling the server', () => {
 const remove = vi.spyOn(adminAssetApi, 'remove').mockResolvedValue();
 setup(true, project, true);
 fireEvent.click(screen.getByRole('tab', { name: /^동영상/ }));
 fireEvent.keyDown(screen.getByRole('button', { name: 'existing.mp4 더보기' }), { key: 'Enter' });
 fireEvent.click(screen.getByRole('menuitem', { name: '삭제' }));
 expect(screen.getByText(/상태 확인 중 · 삭제 예정/)).toBeTruthy();
 fireEvent.keyDown(screen.getByRole('button', { name: 'existing.mp4 더보기' }), { key: 'Enter' });
 fireEvent.click(screen.getByRole('menuitem', { name: '삭제 취소' }));
 expect(remove).not.toHaveBeenCalled();
 expect(screen.queryByText(/삭제 예정/)).toBeNull();
});
it('studio restores a missing original on its stable row and retries only that upload', async () => {
 api.uploadDirectAssetFile.mockRejectedValueOnce(new Error('offline')).mockResolvedValueOnce({ status: 'READY', sessionId: 'retried', generation: 1 });
 const view = setup(true, project, true);
 fireEvent.click(screen.getByRole('tab', { name: /^네이티브/ }));
 fireEvent.change(screen.getByLabelText('네이티브 파일 선택', { selector: 'input' }), { target: { files: [file('resume.zip')] } });
 apply(); await screen.findByRole('button', { name: 'resume.zip 재시도' });
 const id = document.querySelector('[data-file-id]')!.getAttribute('data-file-id');
 view.unmount(); resetDirectUploadTasksForTests();
 setup(true, project, true); apply();
 await waitFor(() => expect(document.querySelector('[data-file-id]')?.getAttribute('data-phase')).toBe('failed'));
 const chooser = screen.getByLabelText('resume.zip 원본 파일 선택');
 expect(document.querySelector('[data-file-id]')!.getAttribute('data-file-id')).toBe(id);
 fireEvent.change(chooser, { target: { files: [file('wrong.zip')] } });
 await screen.findByText('동일한 원본 파일을 선택해 주세요.');
 expect(api.uploadDirectAssetFile).toHaveBeenCalledOnce();
 fireEvent.change(screen.getByLabelText('resume.zip 원본 파일 선택'), { target: { files: [file('resume.zip')] } });
 await waitFor(() => expect(api.uploadDirectAssetFile).toHaveBeenCalledTimes(2));
 expect(document.querySelectorAll('[data-file-id]')).toHaveLength(1);
});
it('studio displays a completed recovered file once when it is already in stored assets', async () => {
 sessionStorage.setItem('pcu.edit-upload-files:3:7', JSON.stringify([{ id: 1, uploadId: 'ready-video', kind: 'VIDEO', zone: 'files', status: 'done', file: { name: 'existing.mp4', size: 1024, type: 'video/mp4' } }]));
 sessionStorage.setItem('pcu.file-upload:3:PROJECT:7:VIDEO:ready-video:outcome', 'ready');
 const { container } = setup(true, project, true);
 fireEvent.click(screen.getByRole('tab', { name: /^동영상/ }));
 await waitFor(() => expect(container.querySelectorAll('.material-file__name')).toHaveLength(1));
 expect(screen.getByRole('tab', { name: /^동영상/ }).textContent).toBe('동영상1');
 expect(api.uploadDirectAssetFile).not.toHaveBeenCalled();
});

const posterProject = { ...project, posterAssetId: 21 };

it('captures expectedPosterAssetId as null at selection for an ordinary poster', async () => {
	api.uploadDirectAssetFile.mockResolvedValue({ status: 'READY', sessionId: 'poster' });
	setup();
	drop([file('new-poster.png')], true);
	apply();
	await waitFor(() => expect(api.uploadDirectAssetFile).toHaveBeenCalledOnce());
	const options = api.uploadDirectAssetFile.mock.calls[0]![4] as Record<string, unknown>;
	expect('expectedPosterAssetId' in options).toBe(true);
	expect(options.expectedPosterAssetId).toBeNull();
});

it('keeps the selection-time null expectedPosterAssetId on retry after refresh shows a student poster pointer', async () => {
	api.uploadDirectAssetFile.mockRejectedValueOnce(new Error('전송 실패')).mockResolvedValueOnce({ status: 'READY', sessionId: 'poster-retry' });
	const { client, rerender } = setup();
	drop([file('new-poster.png')], true);
	apply();
	await screen.findByRole('button', { name: /재시도$/ });
	await waitFor(() => expect(screen.getByTestId('applying').textContent).toBe('false'));
	rerender(<QueryClientProvider client={client}>
		<AdminProjectUploadProvider project={posterProject} projectId={7} limits={limits} canEditContent>
			<ApplyControl />
			<AdminProjectPosterUpload project={posterProject} canEditContent />
			<AdminProjectAssetManager canEditContent /><AdminProjectUploadProgress />
		</AdminProjectUploadProvider>
	</QueryClientProvider>);
	apply();
	await waitFor(() => expect(api.uploadDirectAssetFile).toHaveBeenCalledTimes(2));
	expect(api.uploadDirectAssetFile.mock.calls[1]![4]).toMatchObject({ expectedPosterAssetId: null });
});

it('sends the observed existing poster asset id when replacing an existing poster', async () => {
	api.uploadDirectAssetFile.mockResolvedValue({ status: 'READY', sessionId: 'poster-replacement' });
	setup(true, posterProject);
	drop([file('replacement-poster.png')], true);
	apply();
	await waitFor(() => expect(api.uploadDirectAssetFile).toHaveBeenCalledOnce());
	expect(api.uploadDirectAssetFile.mock.calls[0]![4]).toMatchObject({ expectedPosterAssetId: 21 });
});

it('always requests an empty poster slot for a generated poster filename', async () => {
	api.uploadDirectAssetFile.mockResolvedValue({ status: 'READY', sessionId: 'generated-poster' });
	setup(true, posterProject);
	drop([file('pcu-temporary-7-0123456789abcdef-v2.png')], true);
	apply();
	await waitFor(() => expect(api.uploadDirectAssetFile).toHaveBeenCalledOnce());
	expect(api.uploadDirectAssetFile.mock.calls[0]![1].name).toBe('pcu-temporary-7-0123456789abcdef-v2.png');
	expect(api.uploadDirectAssetFile.mock.calls[0]![4]).toMatchObject({ expectedPosterAssetId: null });
});

it('rejects a new poster selection when canUploadPoster is false without disrupting unrelated files', async () => {
	api.uploadDirectAssetFile.mockResolvedValue({ status: 'READY', sessionId: 'unrelated' });
	setup(true, { ...project, canUploadPoster: false });
	drop([file('screenshot.png')]);
	drop([file('new-poster.png')], true);
	expect(screen.getByTestId('dirty').textContent).toBe('true');
	apply();
	await waitFor(() => expect(api.uploadDirectAssetFile).toHaveBeenCalledOnce());
	expect(api.uploadDirectAssetFile.mock.calls[0]![2]).toBe('IMAGE');
	expect(api.uploadDirectAssetFile.mock.calls.some((call) => call[2] === 'POSTER')).toBe(false);
});
