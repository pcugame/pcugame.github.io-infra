import type { ReactNode } from 'react';
import { Button, DialogFrame, DialogHeader, DialogBody, DialogTitle } from '../../../components/ui';

/** Keep the settings form mounted so closing the dialog preserves unsaved input. */
export function WebglSettingsDialog({ open, busy, onClose, children }: {
	open: boolean; busy: boolean; onClose: () => void; children: ReactNode;
}) {
	return <DialogFrame keepMounted open={open} onClose={onClose} busy={busy} className="webgl-settings-dialog">
		<DialogHeader className="webgl-settings-dialog__header">
			<DialogTitle data-dialog-focus tabIndex={-1}>웹 빌드 설정</DialogTitle>
			<Button variant="secondary" size="small" disabled={busy} onClick={onClose} aria-label="웹 빌드 설정 닫기">닫기</Button>
		</DialogHeader>
		<DialogBody className="webgl-settings-dialog__body">{children}</DialogBody>
	</DialogFrame>;
}
