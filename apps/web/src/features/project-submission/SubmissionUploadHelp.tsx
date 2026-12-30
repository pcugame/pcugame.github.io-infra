import { useState } from 'react';
import { DialogFrame, DialogTitle } from '../../components/ui';
import { env } from '../../lib/env';
import { WebglBuildGuideLink } from '../../components/project/WebglBuildGuideLink';

interface HelpStep {
	title: string;
	image?: string;
	alt: string;
	description: string;
}

const posterSteps: HelpStep[] = [
	{
		title: '포스터 선택',
		image: 'poster-select.webp',
		alt: '작은 포스터 미리보기 옆의 포스터 선택·교체 버튼',
		description: '포스터 영역의 ‘포스터 선택·교체’를 누르거나 파일을 끌어다 놓으세요. JPG·PNG·WebP·PDF 한 개를 선택할 수 있습니다. 이미지 포스터는 작은 미리보기 아래의 ‘포스터 확대’로 확인할 수 있습니다.',
	},
];
const fileSteps: HelpStep[] = [
	{
		title: '파일 선택',
		image: 'files-select.webp',
		alt: '게임·미디어·자료 영역의 파일 선택 버튼',
		description: '‘게임·미디어·자료’에서 ‘파일 선택’을 누르세요. 여러 파일을 함께 선택하거나 끌어다 놓을 수 있습니다. ‘파일 형식·용량 안내’를 펼치면 제한을 확인할 수 있습니다.',
	},
	{
		title: 'ZIP 용도 선택',
		image: 'zip-purpose.webp',
		alt: '선택한 ZIP 파일 바로 아래의 게임·WebGL·첨부자료 용도 버튼',
		description: '각 ZIP 아래의 버튼으로 용도를 고르세요. 다운로드와 브라우저 실행을 모두 제공하려면 각각의 빌드를 ZIP으로 준비하세요.',
	},
	{
		title: '선택한 파일 확인',
		image: 'files-review.webp',
		alt: '파일명·종류와 선택 취소 버튼이 함께 표시된 파일 목록',
		description: '파일명과 용도를 확인하세요. 잘못 선택했다면 ‘선택 취소’를 누르고 다시 선택하세요.',
	},
	{
		title: '작품 제출',
		image: 'submit-action.webp',
		alt: '화면 하단 작업 바의 작품 제출과 미리보기 버튼',
		description: '작품 정보와 파일을 확인한 뒤 하단 작업 바의 ‘작품 제출’을 누르세요. 운영자 화면에서는 ‘작품 등록’으로 표시됩니다. 버튼을 누를 수 없으면 작업 바의 안내를 확인하세요.',
	},
];

function HelpScreenshot({ step }: { step: HelpStep }) {
	const [enlarged, setEnlarged] = useState(false);
	return (
		<figure>
			<div className={`submission-help-image${enlarged ? ' is-enlarged' : ''}`}>
				<img src={`${env.BASE_PATH}help/project-submission/${step.image}`} alt={step.alt} />
			</div>
			<button type="button" className="btn btn--secondary btn--small submission-help-zoom" aria-pressed={enlarged} onClick={() => setEnlarged(!enlarged)}>
				{enlarged ? '이미지 축소' : '이미지 확대'}
			</button>
			<figcaption>{step.description}</figcaption>
		</figure>
	);
}

function SubmissionHelpModal({ title, steps, multiEngine, webglUploadHint, onClose }: {
	title: string;
	steps: HelpStep[];
	webglUploadHint?: string;
	multiEngine?: boolean;
	onClose: () => void;
}) {
	const [stepIndex, setStepIndex] = useState(0);
	const step = steps[stepIndex]!;

	return (
		<DialogFrame size="custom" overlayClassName="modal-overlay submission-help-overlay"
			className="modal-panel submission-help-modal" onClose={onClose}>
			<button type="button" className="modal-close" onClick={onClose} aria-label="도움말 닫기">
				<svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" aria-hidden="true">
					<path d="m18 6-12 12M6 6l12 12" />
				</svg>
			</button>
			<div className="modal-body">
				<DialogTitle className="modal-title">{title}</DialogTitle>
				{steps.length > 1 && (
					<nav className="submission-help-steps" aria-label="파일 업로드 안내 단계">
						{steps.map((item, index) => (
							<button key={item.title} type="button" aria-current={index === stepIndex ? 'step' : undefined}
								onClick={() => setStepIndex(index)} aria-label={`${index + 1}단계: ${item.title}`}>
								<span>{index + 1}</span>{item.title}
							</button>
						))}
					</nav>
				)}
				<section className="submission-help-step" aria-live="polite" aria-atomic="true">
					<h3>{stepIndex + 1}. {step.title}</h3>
					{step.image ? <HelpScreenshot key={step.image} step={step} /> : <p>{step.description}</p>}
					{stepIndex === 1 && webglUploadHint && (
						<div className="submission-help-zip">
							<dl>
								<div><dt>게임</dt><dd>내려받아 실행할 게임 파일</dd></div>
								<div><dt>WebGL</dt><dd>{multiEngine ? '브라우저에서 실행되는 웹 빌드' : '브라우저에서 플레이할 Unity WebGL 빌드'}</dd></div>
								<div><dt>첨부자료</dt><dd>소스 코드·참고 자료 등</dd></div>
							</dl>
							<p>{multiEngine
								? 'Unity, Godot 등 웹 빌드의 실행 HTML과 필요한 파일을 폴더 구조 그대로 ZIP에 담으세요. 실행 HTML이 여러 개이거나 빌드 형식을 확인하기 어려우면 운영자가 검토합니다. 검토가 끝난 뒤 제출을 완료해 주세요.'
								: webglUploadHint}</p>
						</div>
					)}
				</section>
				<div className="submission-help-actions">
					{steps.length > 1 && <>
						<button type="button" className="btn btn--secondary" disabled={stepIndex === 0} onClick={() => setStepIndex(stepIndex - 1)}>이전</button>
						<span>{stepIndex + 1} / {steps.length}</span>
					</>}
					{stepIndex < steps.length - 1
						? <button type="button" className="btn btn--primary" onClick={() => setStepIndex(stepIndex + 1)}>다음</button>
						: <button type="button" className="btn btn--primary" onClick={onClose}>확인</button>}
				</div>
			</div>
		</DialogFrame>
	);
}

function SubmissionHelpButton({ title, steps, multiEngine, webglUploadHint }: {
	title: string;
	steps: HelpStep[];
	webglUploadHint?: string;
	multiEngine?: boolean;
}) {
	const [open, setOpen] = useState(false);
	return (
		<>
			<button type="button" className="submission-upload-help" aria-label={title} aria-haspopup="dialog" onClick={() => setOpen(true)}>
				사용 방법
			</button>
			{open && <SubmissionHelpModal title={title} steps={steps} webglUploadHint={webglUploadHint} multiEngine={multiEngine} onClose={() => setOpen(false)} />}
		</>
	);
}

export function SubmissionPosterHelp({ studio = false }: { studio?: boolean }) {
	return <SubmissionHelpButton title="포스터 사용 방법" steps={studio ? [{ title: '포스터 선택', alt: '', description: '포스터 영역의 ‘파일 선택’을 누르거나 파일을 끌어다 놓으세요. JPG·PNG·WebP·PDF 한 개를 선택할 수 있습니다. 선택한 이미지 포스터는 전시 카드와 마지막 미리보기 단계에서 확인할 수 있습니다. PDF 포스터는 업로드 처리 후 첫 페이지가 표시됩니다. 기존 포스터를 삭제해도 ‘삭제 취소’로 되돌릴 수 있으며, 변경사항은 최종 제출·적용 후 반영됩니다.' }] : posterSteps} />;
}

export function SubmissionFilesHelp({ webglUploadHint, multiEngine }: { webglUploadHint: string; multiEngine?: boolean }) {
	return <span className="submission-guide-links">
		<SubmissionHelpButton title="파일 업로드 사용 방법" steps={fileSteps} webglUploadHint={webglUploadHint} multiEngine={multiEngine} />
		<WebglBuildGuideLink multiEngine={multiEngine} />
	</span>;
}
