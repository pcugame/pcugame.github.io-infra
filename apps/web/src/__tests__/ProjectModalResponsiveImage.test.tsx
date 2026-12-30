/* @vitest-environment jsdom */

import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { MemoryRouter, Routes, Route } from 'react-router-dom';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { PublicProjectDetailResponse, ResponsiveImage } from '@pcu/contracts';

const mocks = vi.hoisted(() => ({
	getProjectDetail: vi.fn(),
}));

vi.mock('../features/auth', () => ({ useMe: () => ({ user: null, isPending: false }) }));

vi.mock('../lib/api', () => ({
	publicApi: {
		getProjectDetail: mocks.getProjectDetail,
	},
}));

import { ProjectModal } from '../components/project/ProjectModal';
import ProjectDetailPage from '../pages/ProjectDetailPage';

const poster: ResponsiveImage = {
	original: {
		url: 'https://images.test/poster-original.webp',
		width: 1600,
		height: 2240,
	},
	renditions: [
		{
			profile: 'CARD_480',
			url: 'https://images.test/poster-card.webp',
			width: 480,
			height: 672,
		},
		{
			profile: 'DISPLAY_960',
			url: 'https://images.test/poster-display.webp',
			width: 960,
			height: 1344,
		},
	],
};

const screenshot: ResponsiveImage = {
	original: {
		url: 'https://images.test/screenshot-original.webp',
		width: 1920,
		height: 1080,
	},
	renditions: [{
		profile: 'DISPLAY_960',
		url: 'https://images.test/screenshot-display.webp',
		width: 960,
		height: 540,
	}],
};

const project: PublicProjectDetailResponse = {
	visibility: 'PUBLIC', exhibitionVisibility: 'PUBLIC', canChangeVisibility: false,
	id: 1,
	year: 2026,
	slug: 'responsive-game',
	title: 'Responsive Game',
	platforms: ['WEB'],
	isIncomplete: false,
	video: null,
	videos: [],
	members: [],
	images: [{ id: 10, kind: 'IMAGE', image: screenshot }],
	poster,
	status: 'PUBLISHED',
};

afterEach(() => {
	cleanup();
	vi.clearAllMocks();
});

function renderModal(onClose = vi.fn()) {
	const queryClient = new QueryClient({
		defaultOptions: { queries: { retry: false } },
	});
	return render(
		<QueryClientProvider client={queryClient}>
			<MemoryRouter>
				<ProjectModal slug={project.slug} year={project.year} onClose={onClose} />
			</MemoryRouter>
		</QueryClientProvider>,
	);
}

describe('ProjectModal responsive images', () => {
	it.each([false, true])('shows all awards with or without media (media: %s)', async (withMedia) => {
		mocks.getProjectDetail.mockResolvedValue({
			...project,
			poster: withMedia ? poster : undefined,
			images: [],
			awards: [
				{ id: 1, name: '대상', sortOrder: 0, builtinKey: 'trophy', assetId: null },
				{ id: 2, name: '관객상', sortOrder: 1, builtinKey: null, assetId: 20, imageUrl: 'https://images.test/award.webp' },
			],
		});
		renderModal();
		const awards = await screen.findByRole('group', { name: '수상 내역' });
		expect(awards.textContent).toBe('대상관객상');
		const images = awards.querySelectorAll('img');
		expect(images[0].getAttribute('src')).toContain('/awards/trophy.svg');
		expect(images[1].getAttribute('src')).toBe('https://images.test/award.webp');
	});

	it.each([undefined, []])('omits the award group for an unawarded project (%s)', async (awards) => {
		mocks.getProjectDetail.mockResolvedValue({ ...project, awards });
		renderModal();
		await screen.findByText(project.title);
		expect(screen.queryByRole('group', { name: '수상 내역' })).toBeNull();
	});

	it.each([false, true])('only closes on an unhandled Escape (video visible: %s)', async (videoVisible) => {
		mocks.getProjectDetail.mockResolvedValue(videoVisible ? {
			...project,
			poster: undefined,
			videos: [{ assetId: 21, sortOrder: 0, role: 'MAIN', url: 'https://videos.test/main.mp4', mimeType: 'video/mp4' }],
		} : project);
		const onClose = vi.fn();
		renderModal(onClose);
		await screen.findByText(project.title);
		for (const key of [' ', 'ArrowLeft', 'ArrowRight', 'Enter', 'm']) fireEvent.keyDown(document, { key });
		const handledEscape = new KeyboardEvent('keydown', { key: 'Escape', cancelable: true });
		handledEscape.preventDefault();
		fireEvent(document, handledEscape);
		expect(onClose).not.toHaveBeenCalled();
		fireEvent.keyDown(document, { key: 'Escape' });
		expect(onClose).toHaveBeenCalledOnce();
	});

	it('passes playback renditions into the modal player', async () => {
		mocks.getProjectDetail.mockResolvedValue({ ...project, poster: undefined, videos: [{
			assetId: 21, sortOrder: 0, role: 'MAIN', url: 'https://videos.test/fallback.mp4', mimeType: 'video/mp4',
			playbacks: [{ profile: 'native', quality: 'max', status: 'READY', mimeType: 'video/mp4',
				url: 'https://videos.test/native.mp4', frameRate: 60, width: 1920, height: 1080 }],
		}] });
		const { baseElement: container } = renderModal();
		await waitFor(() => expect(container.querySelector('source')?.src).toBe('https://videos.test/native.mp4'));
	});

	it('uses shared candidates for media and tabs, then the original in lightbox', async () => {
		mocks.getProjectDetail.mockResolvedValue(project);
		const { baseElement: container } = renderModal();

		await waitFor(() => {
			expect(container.querySelector('.modal-visual__img')).not.toBeNull();
		});

		const posterVisual = container.querySelector<HTMLImageElement>('.modal-visual__img');
		expect(posterVisual?.getAttribute('srcset')).toContain(`${poster.renditions[1]?.url} 960w`);
		expect(posterVisual?.getAttribute('sizes')).toBe('(max-width: 768px) 100vw, 960px');

		const tabs = container.querySelectorAll<HTMLImageElement>('.modal-media-tab__thumb');
		expect(tabs).toHaveLength(2);
		expect(tabs[0]?.getAttribute('sizes')).toBe('96px');

		fireEvent.click(screen.getByText('사진 1').closest('button')!);
		const screenshotVisual = container.querySelector<HTMLImageElement>('.modal-visual__img');
		expect(screenshotVisual?.getAttribute('src')).toBe(screenshot.original.url);
		expect(screenshotVisual?.getAttribute('srcset')).toContain(
			`${screenshot.renditions[0]?.url} 960w`,
		);

		fireEvent.click(screen.getByRole('button', { name: '확대해서 보기' }));
		const lightbox = screen.getByRole('img', { name: '확대 이미지' });
		expect(lightbox.getAttribute('src')).toBe(screenshot.original.url);
		expect(lightbox.getAttribute('srcset')).toBeNull();
	});

	it.each([false, true])('labels and navigates videos without retaining a prior playback error (legacy API: %s)', async (legacy) => {
		mocks.getProjectDetail.mockResolvedValue({
			...project,
			video: { ...(legacy ? {} : { assetId: 21, sortOrder: 0, role: 'MAIN' }), url: 'https://videos.test/main.mp4', mimeType: 'video/mp4' },
			videos: [
				{ ...(legacy ? {} : { assetId: 21, sortOrder: 0, role: 'MAIN' }), url: 'https://videos.test/main.mp4', mimeType: 'video/mp4' },
				{ ...(legacy ? {} : { assetId: 22, sortOrder: 1, role: 'ADDITIONAL' }), url: 'https://videos.test/additional.mp4', mimeType: 'video/mp4' },
			],
		});
		const { baseElement: container } = renderModal();

		await screen.findByRole('button', { name: '동영상' });
		fireEvent.click(screen.getByRole('button', { name: '동영상' }));
		expect(screen.getByText('메인 영상')).toBeTruthy();
		expect(screen.getByRole('button', { name: '추가 영상 1' })).toBeTruthy();

		fireEvent.error(container.querySelector('video')!);
		expect(screen.getByText(/영상을 불러올 수 없습니다\./)).toBeTruthy();
		fireEvent.click(screen.getByRole('button', { name: '추가 영상 1' }));
		expect(screen.getByText('추가 영상 1')).toBeTruthy();
		expect(container.querySelector('video')).not.toBeNull();
	});
});

 it.each([true, false])('renders awards on the direct detail route only when awarded (%s)', async (awarded) => {
  mocks.getProjectDetail.mockResolvedValue({ ...project, awards: awarded ? [
    { id: 1, name: '우수상', sortOrder: 2, builtinKey: 'medal', assetId: null },
  ] : [] });
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  render(<QueryClientProvider client={client}>
    <MemoryRouter initialEntries={['/years/2026/projects/responsive-game']}>
      <Routes><Route path="/years/:year/projects/:slug" element={<ProjectDetailPage />} /></Routes>
    </MemoryRouter>
  </QueryClientProvider>);
  await screen.findByRole('heading', { name: project.title });
  expect(Boolean(screen.queryByRole('group', { name: '수상 내역' }))).toBe(awarded);
  if (awarded) expect(screen.getByText('우수상')).toBeTruthy();
 });
