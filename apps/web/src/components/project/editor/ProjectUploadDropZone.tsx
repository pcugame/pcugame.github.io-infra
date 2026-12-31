import { IconUpload } from '@tabler/icons-react';
import type { ReactNode } from 'react';
import { UppyDropArea } from '../../common/UppyPicker';
import type { UploadZone } from '../../../lib/upload/project-files';

interface Props {
	zone: UploadZone;
	enabled: boolean;
	onFiles: (files: File[]) => void;
	/** Preview and enlargement controls, separate from the file-selection button. */
	children?: ReactNode;
	/** Queue and controls outside the button, within the drop area. */
	footer?: ReactNode;
	hint?: string;
	label?: string;
	accept?: string;
	multiple?: boolean;
	compact?: boolean;
}

export function ProjectUploadDropZone({ zone, enabled, onFiles, children, footer, hint, label: customLabel, accept, multiple, compact = false }: Props) {
	const poster = zone === 'poster';
	const label = customLabel ?? (poster ? '포스터 파일 선택' : '게임·미디어·자료 선택');
	return (
		<UppyDropArea
			enabled={enabled}
			onFiles={onFiles}
			label={label}
			multiple={multiple ?? !poster}
			accept={accept ?? (poster ? '.jpg,.jpeg,.png,.webp,.pdf,image/jpeg,image/png,image/webp,application/pdf' : undefined)}
		>
			{({ drop, open, input, highlighted, hovered }) => (
				<div
					{...drop}
					className={`project-upload-drop project-upload-drop--${zone}${compact ? ' project-upload-drop--compact' : ''}${highlighted ? ' is-file-dragging' : ''}${hovered ? ' is-drag-over' : ''}`}
				>
					{children}
					<button
						type="button"
						className="project-upload-drop__select"
						disabled={!enabled}
						aria-label={label}
						onClick={open}
					>
						{!poster && !compact && (
							<IconUpload className="project-upload-drop__icon" size={48} stroke={1.6} aria-hidden="true" />
						)}
						{!compact && <span className="project-upload-drop__prompt">
							{hovered ? '여기에 놓으세요' : poster ? '포스터를 드래그 앤 드롭' : '파일을 드래그 앤 드롭'}
						</span>}
						{enabled && (
							<span className="project-upload-drop__browse">
								{hovered ? '놓아서 파일 선택' : poster && !compact ? '포스터 선택·교체' : '파일 선택'}
							</span>
						)}
						<span className="field-hint">
							{hint ??
								(poster
									? 'JPG · PNG · WebP · PDF 한 개'
									: '이미지 · 동영상 · 문서 · 첨부자료 / ZIP은 용도를 선택해 주세요')}
						</span>
					</button>
					{input}
					{footer}
				</div>
			)}
		</UppyDropArea>
	);
}
