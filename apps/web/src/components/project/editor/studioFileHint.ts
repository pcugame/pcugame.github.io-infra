import type { ClientUploadLimits, MaterialUploadLimits } from '../../../lib/upload-limits';
import { formatFileSizeMb } from '../../../lib/upload/fileValidation';

export function studioFileHint(kind: 'POSTER' | 'GAME' | 'WEBGL' | 'VIDEO' | 'IMAGE', limits: ClientUploadLimits, materialLimits?: MaterialUploadLimits, multiEngine = false) {
	if (kind === 'POSTER') return `JPG · PNG · WebP 최대 ${limits.posterMaxMb}MB / PDF 최대 ${limits.posterPdfMaxMb}MB`;
	if (multiEngine && kind === 'WEBGL') return `웹 빌드 ZIP 1개 · 최대 ${limits.gameMaxMb}MB. 실행 HTML과 필요한 파일을 폴더 구조 그대로 압축하세요. 실행 파일이 여러 개면 운영자가 확인합니다.`;
	if (multiEngine && kind === 'GAME') return `다운로드용 ZIP 1개 · 최대 ${limits.gameMaxMb}MB. 실행 파일과 리소스를 함께 넣으세요. Unreal 등은 운영자 검토를 거칩니다.`;
	if (kind === 'GAME' || kind === 'WEBGL') return `${kind === 'WEBGL' ? 'Unity WebGL' : '다운로드용'} ZIP 1개 · 최대 ${limits.gameMaxMb}MB`;
	if (kind === 'VIDEO') return `영상 최대 5개 · 파일당 ${limits.videoMaxMb}MB`;
	return `JPG·PNG·WebP ${limits.imageMaxMb}MB / PDF·ZIP 등${materialLimits ? ` ${formatFileSizeMb(materialLimits.maxBytes)}MB · ${materialLimits.maxCount}개` : ''}`;
}
