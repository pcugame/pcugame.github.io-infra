import { usePreventWindowClose } from '../../components/common/usePreventWindowClose';
import { UploadProgressModal } from '../../components/common/UploadProgressModal';
import { hasUploadDialog, subscribeUploadPresentation } from './presentation';
import { useMemo, useSyncExternalStore } from 'react';
import {
	failUpload,
	finishUpload,
	getUploadSnapshot,
	getVisibleUploadTask,
	startUpload,
	subscribeToUploads,
	updateUpload,
} from './store';
import { UploadManagerContext } from './context';
import type { UploadManager } from './context';
import type { UploadTask } from './types';

function phaseLabel(task: UploadTask): string {
	switch (task.phase) {
		case 'preparing':
			return '준비 중';
		case 'uploading':
			return '업로드 중';
		case 'processing':
			return '서버 처리 중';
		case 'completing':
			return '완료 중';
		case 'done':
			return '완료';
		case 'error':
			return '오류';
		default:
			return '진행 중';
	}
}

function statusMessage(task: UploadTask): string {
	if (task.phase === 'error') {
		return task.errorMessage ?? '업로드 중 오류가 발생했습니다.';
	}
	if (task.phase === 'processing') {
		return task.processingMessage ?? '서버 처리 중입니다. 이 창을 닫거나 새로고침하지 마세요.';
	}
	if (task.phase === 'completing' || task.phase === 'done') {
		return '업로드를 마무리하고 있습니다.';
	}
	return '업로드가 끝날 때까지 이 창을 닫거나 새로고침하지 마세요.';
}

function UploadOverlay() {
	useSyncExternalStore(subscribeToUploads, getUploadSnapshot, getUploadSnapshot);
	const covered = useSyncExternalStore(subscribeUploadPresentation, hasUploadDialog, hasUploadDialog);
	const task = getVisibleUploadTask();
	usePreventWindowClose(covered && !!task);
	if (!task || covered) return null;

	return (
		<UploadProgressModal open title={task.title} phase={phaseLabel(task)}
			percent={task.percent} loadedBytes={task.loadedBytes} totalBytes={task.totalBytes}
			status={statusMessage(task)} />
	);
}

export function UploadProvider({ children }: { children: React.ReactNode }) {
	const manager = useMemo<UploadManager>(
		() => ({
			startUpload,
			updateUpload,
			finishUpload,
			failUpload,
		}),
		[],
	);

	return (
		<UploadManagerContext.Provider value={manager}>
			{children}
			<UploadOverlay />
		</UploadManagerContext.Provider>
	);
}
