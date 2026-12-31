import Uppy from '@uppy/core';
import { UppyContextProvider, useDropzone, useFileInput } from '@uppy/react';
import {
	useEffectEvent, useId, useLayoutEffect, useState, useSyncExternalStore,
	type ComponentPropsWithRef, type HTMLAttributes, type ReactNode,
} from 'react';

interface Selection {
	enabled: boolean;
	onFiles: (files: File[]) => void;
}

// The submission owns the selected originals after classification. Release the
// picker batch immediately, including when two originals have identical names.
function SelectionProvider({ enabled, onFiles, children }: Selection & { children: ReactNode }) {
	const id = useId();
	const [picker, setPicker] = useState<Uppy>();
	const selected = useEffectEvent((files: File[]) => {
		if (enabled && files.length) onFiles(files);
	});

	useLayoutEffect(() => {
		let sequence = 0;
		const uppy = new Uppy({
			id,
			onBeforeFileAdded: file => ({ ...file, id: String(++sequence) }),
		});
		uppy.on('files-added', batch => {
			uppy.clear();
			selected(batch.flatMap(file => file.data instanceof File ? [file.data] : []));
		});
		setPicker(uppy);
		return () => uppy.destroy();
	}, [id]);

	return picker && <UppyContextProvider uppy={picker}>{children}</UppyContextProvider>;
}

type InputProps = Omit<ComponentPropsWithRef<'input'>, 'type' | 'onChange'>;
function FileInput(props: InputProps) {
	const { getInputProps } = useFileInput({ multiple: props.multiple ?? false, accept: props.accept });
	return <input {...getInputProps()} {...props} />;
}

export function UppyFileInput({ onFiles, ...props }: InputProps & Pick<Selection, 'onFiles'>) {
	return <SelectionProvider enabled={!props.disabled} onFiles={onFiles}>
		<FileInput {...props} />
	</SelectionProvider>;
}

// Uppy handles the local target. Observe the window once so all other targets
// can highlight too, and dropping outside a target never navigates away.
const observers = new Set<() => void>();
let depth = 0;
const dragging = () => depth > 0;
function subscribe(observer: () => void) {
	observers.add(observer);
	if (observers.size === 1) {
		window.addEventListener('dragenter', enter, true);
		window.addEventListener('dragleave', leave, true);
		window.addEventListener('dragover', prevent, true);
		window.addEventListener('drop', reset, true);
		window.addEventListener('dragend', reset);
		window.addEventListener('blur', reset);
	}
	return () => {
		observers.delete(observer);
		if (observers.size) return;
		depth = 0;
		window.removeEventListener('dragenter', enter, true);
		window.removeEventListener('dragleave', leave, true);
		window.removeEventListener('dragover', prevent, true);
		window.removeEventListener('drop', reset, true);
		window.removeEventListener('dragend', reset);
		window.removeEventListener('blur', reset);
	};
}
function prevent(event: DragEvent) {
	if (event.dataTransfer?.types.includes('Files')) event.preventDefault();
}
function enter(event: DragEvent) {
	if (event.dataTransfer?.types.includes('Files') && ++depth === 1) observers.forEach(listener => listener());
}
function leave() {
	if (depth > 0 && --depth === 0) observers.forEach(listener => listener());
}
function reset(event: Event) {
	if (event.type === 'drop') prevent(event as DragEvent);
	depth = 0;
	observers.forEach(listener => listener());
}

interface DropAreaProps extends Selection {
	label: string;
	accept?: string;
	multiple: boolean;
	children: (picker: {
		drop: HTMLAttributes<HTMLDivElement>;
		input: ReactNode;
		open: () => void;
		highlighted: boolean;
		hovered: boolean;
	}) => ReactNode;
}

function DropTarget({ label, accept, multiple, enabled, children }: Omit<DropAreaProps, 'onFiles'>) {
	const active = useSyncExternalStore(subscribe, dragging);
	const [localDepth, setLocalDepth] = useState(0);
	if (!active && localDepth) setLocalDepth(0);
	const { getRootProps, getInputProps } = useDropzone({
		onDragEnter: event => {
			if ((event as DragEvent).dataTransfer?.types.includes('Files')) {
				setLocalDepth(count => count + 1);
			}
		},
		onDragLeave: () => setLocalDepth(count => Math.max(0, count - 1)),
		onDragOver: event => {
			const data = (event as DragEvent).dataTransfer;
			if (data) data.dropEffect = enabled ? 'copy' : 'none';
		},
	});
	// Keep the open action on actual buttons. The target includes previews,
	// removal controls and other keyboard-accessible children.
	const { onDragEnter, onDragLeave, onDragOver, onDrop, onClick } = getRootProps();
	return children({
		drop: { onDragEnter, onDragLeave, onDragOver, onDrop },
		input: <input {...getInputProps()} hidden disabled={!enabled} aria-label={label} accept={accept} multiple={multiple} />,
		open: onClick,
		highlighted: enabled && active,
		hovered: enabled && active && localDepth > 0,
	});
}

export function UppyDropArea({ onFiles, ...props }: DropAreaProps) {
	return <SelectionProvider enabled={props.enabled} onFiles={onFiles}>
		<DropTarget {...props} />
	</SelectionProvider>;
}
