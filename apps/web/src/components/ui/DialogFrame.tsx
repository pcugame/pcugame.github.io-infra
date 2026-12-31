import * as Dialog from '@radix-ui/react-dialog';
import { useCallback, useRef, useState, type ComponentPropsWithRef } from 'react';
import { createPortal } from 'react-dom';

export type DialogFrameProps = Omit<ComponentPropsWithRef<typeof Dialog.Content>, 'onClose' | 'forceMount'> & {
	size?: 'sm' | 'md' | 'lg' | 'custom';
	overlayClassName?: string;
	open?: boolean;
	onClose?: () => void;
	busy?: boolean;
	closeOnOutside?: boolean;
	keepMounted?: boolean;
};

/** Only mount a Radix layer while open. A parked form retains inputs and live
 * upload effects without leaving a hidden focus scope or Escape listener. */
export function DialogFrame({
	size = 'md', className, overlayClassName = 'dialog-overlay', open = true, onClose, busy = false,
	closeOnOutside = true, keepMounted = false, children, onEscapeKeyDown, onPointerDownOutside,
	onOpenAutoFocus, onCloseAutoFocus, ...props
}: DialogFrameProps) {
	const previousFocus = useRef<HTMLElement | null>(null);
	const [host] = useState(() => keepMounted ? document.createElement('div') : null);
	const attach = useCallback((element: HTMLDivElement | null) => {
		if (element && host) element.append(host);
	}, [host]);
	const locked = busy || !onClose;
	const panel = size === 'custom' ? className : ['dialog-frame', 'dialog-frame--' + size, className].filter(Boolean).join(' ');

	return (
		<Dialog.Root open={open} onOpenChange={next => { if (!next && !locked) onClose(); }}>
			{host && createPortal(children, host)}
			{host && !open && <div hidden inert ref={attach} />}
			<Dialog.Portal>
				<Dialog.Overlay className={overlayClassName}>
					<Dialog.Content
						{...props}
						aria-modal="true"
						className={panel}
						onEscapeKeyDown={event => {
							// Radix captures Escape before the focused field's reset handler runs.
							if (locked || (event.target instanceof HTMLElement && event.target.dataset.dialogEscape === 'local')) {
								event.preventDefault();
							}
							onEscapeKeyDown?.(event);
						}}
						onPointerDownOutside={event => {
							if (locked || !closeOnOutside) event.preventDefault();
							onPointerDownOutside?.(event);
						}}
						onOpenAutoFocus={event => {
							previousFocus.current = document.activeElement instanceof HTMLElement ? document.activeElement : null;
							onOpenAutoFocus?.(event);
							const target = event.target instanceof HTMLElement && event.target.querySelector<HTMLElement>('[data-dialog-focus]');
							if (target && !event.defaultPrevented) {
								event.preventDefault();
								target.focus({ preventScroll: true });
							}
						}}
						onCloseAutoFocus={event => {
							onCloseAutoFocus?.(event);
							const previous = previousFocus.current;
							if (!event.defaultPrevented && previous?.isConnected && document.activeElement === document.body) {
								event.preventDefault();
								previous.focus({ preventScroll: true });
							}
						}}
					>
						{host ? <div className="dialog-content-host" ref={attach} /> : children}
					</Dialog.Content>
				</Dialog.Overlay>
			</Dialog.Portal>
		</Dialog.Root>
	);
}

export function DialogHeader({ className, ...props }: ComponentPropsWithRef<'header'>) {
	return <header {...props} className={['dialog-frame__header', className].filter(Boolean).join(' ')} />;
}

export function DialogBody({ className, ...props }: ComponentPropsWithRef<'div'>) {
	return <div {...props} className={['dialog-frame__body', className].filter(Boolean).join(' ')} />;
}

export function DialogFooter({ className, ...props }: ComponentPropsWithRef<'footer'>) {
	return <footer {...props} className={['dialog-frame__footer', className].filter(Boolean).join(' ')} />;
}
