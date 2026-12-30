import { DialogFrame, DialogTitle, DialogDescription, ProgressBar } from '../ui';
import { usePreventWindowClose } from './usePreventWindowClose';

interface UploadProgressModalProps {
	open: boolean;
	title: string;
	percent?: number | null;
	loadedBytes?: number;
	totalBytes?: number;
	status?: string;
	phase?: string;
}

function formatBytes(bytes?: number): string {
	if (!bytes || bytes <= 0) return '';
	if (bytes >= 1024 * 1024) return `${(bytes / 1024 / 1024).toFixed(1)}MB`;
	return `${Math.max(1, Math.round(bytes / 1024))}KB`;
}

export function UploadProgressModal({
	open,
	title,
	percent,
	loadedBytes,
	totalBytes,
	status,
	phase,
}: UploadProgressModalProps) {
	usePreventWindowClose(open);

	if (!open) return null;

	const safePercent = Math.max(0, Math.min(100, percent ?? 0));
	const hasKnownTotal = totalBytes != null && totalBytes > 0;

	return (
		<DialogFrame size="custom" overlayClassName="upload-progress-modal" className="upload-progress-modal__panel">
			<div className="upload-progress-modal__head">
				<DialogTitle asChild><strong>{title}</strong></DialogTitle>
				<span>{phase ?? '진행 중'}</span>
			</div>
			<ProgressBar className="upload-progress-modal__progress" aria-label={title} value={hasKnownTotal ? safePercent : undefined} />
			<div className="upload-progress-modal__meta">
				<span>{hasKnownTotal ? `${safePercent}%` : phase ?? '전송 준비 중'}</span>
				{hasKnownTotal && (
					<span>
						{formatBytes(loadedBytes)} / {formatBytes(totalBytes)}
					</span>
				)}
			</div>
			<DialogDescription className="upload-progress-modal__status" role="status">
				{status ?? '업로드가 끝날 때까지 이 창을 닫거나 새로고침하지 마세요.'}
			</DialogDescription>
		</DialogFrame>
	);
}
