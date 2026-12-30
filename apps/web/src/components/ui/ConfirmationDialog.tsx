import * as AlertDialog from '@radix-ui/react-alert-dialog';
import { useRef, type ReactNode } from 'react';

interface Props {
	title: string;
	description: string;
	action: string;
	cancel?: string;
	onConfirm: () => void;
	onClose: () => void;
	busy?: boolean;
	destructive?: boolean;
	children?: ReactNode;
}

/** The owner closes the dialog when the action settles. Cancel gets initial focus. */
export function ConfirmationDialog({ title, description, action, cancel = '취소', onConfirm, onClose, busy, destructive, children }: Props) {
	const previous = useRef<HTMLElement | null>(null);
	return (
		<AlertDialog.Root open onOpenChange={open => { if (!open && !busy) onClose(); }}>
			<AlertDialog.Portal>
				<AlertDialog.Overlay className="dialog-overlay confirmation-overlay">
					<AlertDialog.Content className="dialog-frame dialog-frame--sm confirmation-dialog" aria-modal="true"
						onOpenAutoFocus={() => {
							previous.current = document.activeElement instanceof HTMLElement ? document.activeElement : null;
						}}
						onCloseAutoFocus={event => {
							event.preventDefault();
							if (previous.current?.isConnected && document.activeElement === document.body) previous.current.focus({ preventScroll: true });
						}}
						onEscapeKeyDown={event => { if (busy) event.preventDefault(); }}>
						<div className="dialog-frame__body">
							<AlertDialog.Title>{title}</AlertDialog.Title>
							{children}
							<AlertDialog.Description>{description}</AlertDialog.Description>
						</div>
						<div className="dialog-frame__footer">
							<AlertDialog.Cancel className="btn btn--secondary" disabled={busy}>{cancel}</AlertDialog.Cancel>
							<AlertDialog.Action className={destructive ? 'btn btn--danger' : 'btn btn--primary'} disabled={busy}
								onClick={event => { event.preventDefault(); onConfirm(); }}>{action}</AlertDialog.Action>
						</div>
					</AlertDialog.Content>
				</AlertDialog.Overlay>
			</AlertDialog.Portal>
		</AlertDialog.Root>
	);
}
