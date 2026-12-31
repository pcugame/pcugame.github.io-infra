import { Button, SelectField, StatusBadge, TextareaField, TextField } from '../../../components/ui';
import { useState } from 'react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import type { BuildReview, BuildReviewSummary } from '@pcu/contracts';
import { api, isApiError } from '../../../lib/api/client';
import { env } from '../../../lib/env';
import { useViewerKey } from '../../../lib/query';
import { getApiErrorMessage } from '../../../lib/api';

const reasonLabels: Record<string, string> = {
	'ambiguous-web-entry': '실행 가능한 HTML이 여러 개입니다. 게임을 시작할 파일을 선택해 주세요.',
	'unverified-web-export': '실행 HTML을 찾았지만 웹 빌드 형식을 확인할 수 없습니다.',
	'unverified-native-export': '실행 파일과 게임 리소스가 올바르게 구성됐는지 확인해 주세요.',
	'html-analysis-budget': 'HTML이 커서 전체 내용을 분석하지 못했습니다.',
	'script-dependency-budget': '페이지에서 참조한 스크립트 수가 자동 검사 한도를 넘었습니다.',
	'inspection-byte-budget': '자동 검사 용량을 초과했습니다.',
	'ue-executable-project-binding-unverified': 'Unreal 실행 파일과 패키지가 같은 프로젝트인지 확인해 주세요.',
	'mock-review': '개발 환경에서 생성한 검토 예시입니다.',
};
function formatSize(bytes: number) {
	if (bytes < 1024) return bytes + ' B';
	if (bytes < 1024 ** 2) return (bytes / 1024).toFixed(1) + ' KiB';
	return (bytes / 1024 ** 2).toFixed(1) + ' MiB';
}

export function BuildReviewPanel({ projectId }: { projectId?: number }) {
	const viewerKey = useViewerKey();
	const query = useQuery({
		queryKey: viewerKey(['build-reviews', projectId]),
		queryFn: () =>
			api.get<BuildReviewSummary[]>(projectId ? `/api/admin/build-reviews?projectId=${projectId}` : '/api/admin/build-reviews'),
		refetchInterval: 15000,
	});
	return (
		<section className="build-reviews" aria-label="빌드 검토">
			<h2>{projectId ? '빌드 검토' : '검토 대기'} {query.data && <StatusBadge tone={query.data.length ? 'warning' : 'neutral'}>{query.data.length}{query.data.length === 100 ? '+' : ''}건</StatusBadge>}</h2>
			{query.isLoading && <p>검토 목록을 불러오는 중입니다.</p>}
			{query.error && <p role="alert">{getApiErrorMessage(query.error)}</p>}
			{query.data?.length === 0 && <p>검토 대기 중인 빌드가 없습니다.</p>}
			{!query.error && query.data?.map((review) => (
				<ReviewSummary key={`${review.id}:${review.version}`} review={review} />
			))}
		</section>
	);
}
function ReviewSummary({ review }: { review: BuildReviewSummary }) {
	const [open, setOpen] = useState(false);
	const viewerKey = useViewerKey();
	const detail = useQuery({
		queryKey: viewerKey(['build-reviews', 'detail', review.id, review.version]),
		gcTime: 0,
		queryFn: () => api.get<BuildReview>(`/api/admin/build-reviews/${review.id}`),
		enabled: open,
	});
	return (
		<details className="build-review" onToggle={(event) => setOpen(event.currentTarget.open)}>
			<summary>
				<StatusBadge tone="info">{review.kind === 'WEBGL' ? '웹 빌드' : '게임 빌드'}</StatusBadge>
				<strong>{review.originalName}</strong>
				<span>작품 #{review.projectId} · {formatSize(review.totalBytes)}</span>
			</summary>
			{open && detail.isLoading && <p>검토 내용을 불러오는 중입니다.</p>}
			{open && detail.error && <p role="alert">{getApiErrorMessage(detail.error)}</p>}
			{open && !detail.error && detail.data && (detail.data.decision === 'PENDING' && review.version === detail.data.version
				? <Review review={detail.data} />
				: <p className="field-hint" role="status">이미 처리된 검토입니다. 목록을 갱신해 주세요.</p>)}
		</details>
	);
}
function Review({ review }: { review: BuildReview }) {
	const qc = useQueryClient();
	const [reason, setReason] = useState(''),
		[entry, setEntry] = useState(review.inspection.entryPath ?? '');
	const [busy, setBusy] = useState(false),
		[error, setError] = useState<string | null>(null);
	async function decide(decision: 'APPROVED' | 'REJECTED') {
		setBusy(true);
		setError(null);
		try {
			await api.post(`/api/admin/build-reviews/${review.id}/decision`, {
				decision,
				reason,
				version: review.version,
				...(decision === 'APPROVED' && review.kind === 'WEBGL' && !review.inspection.entryPath
					? { entryPath: entry }
					: {}),
			});
			await qc.invalidateQueries({ queryKey: ['build-reviews'] });
		} catch (cause) {
			if (isApiError(cause) && cause.status === 409) {
				setError('검토 상태가 변경되었습니다. 최신 상태를 확인해 주세요.');
				await qc.invalidateQueries({ queryKey: ['build-reviews'] });
			} else setError(getApiErrorMessage(cause));
		} finally {
			setBusy(false);
		}
	}
	async function download() {
		setBusy(true);
		setError(null);
		try {
			const grant = await api.post<{ url: string }>('/api/file-access', {
				url: `${env.API_BASE_URL}/api/admin/build-reviews/${review.id}/download`,
			});
			const link = document.createElement('a');
			link.href = grant.url;
			link.download = review.originalName;
			link.rel = 'noopener noreferrer';
			link.click();
		} catch (cause) {
			setError(getApiErrorMessage(cause));
		} finally {
			setBusy(false);
		}
	}
	const { inspection } = review;
	const explanations = [...new Set(inspection.reasons.flatMap(reason => reasonLabels[reason] ? [reasonLabels[reason]] : []))];
	return (
		<div className="build-review__body">
			<p>엔진 후보 <strong>{inspection.engines.join(', ') || '미확인'}</strong></p>
			{explanations.map(text => <p key={text}>{text}</p>)}
			{!explanations.length && <p>자동 검사로 빌드 구성을 확인하지 못했습니다. 파일 구성과 검사 기록을 확인해 주세요.</p>}
			<details>
				<summary>검사 기록</summary>
				<ul>
					{[...inspection.reasons, ...inspection.evidence].map((item, index) => (
						<li key={index}>{item}</li>
					))}
				</ul>
			</details>
			<FileInventory files={inspection.files} />
			<div>
				<Button variant="secondary" size="small" disabled={busy} onClick={() => void download()}>원본 다운로드</Button>
				<p className="field-hint">구조 검사만 진행했습니다. 출처를 신뢰할 수 없는 파일은 격리된 환경에서 확인하세요.</p>
			</div>
			{review.kind === 'WEBGL' && (inspection.entryPath
				? <p>실행 HTML <code>{inspection.entryPath}</code></p>
				: <SelectField label="실행 HTML" value={entry} disabled={busy} onChange={event => setEntry(event.target.value)}>
					<option value="">선택해 주세요</option>
					{inspection.entryCandidates.map(path => <option key={path} value={path}>{path}</option>)}
				</SelectField>)}
			<TextareaField label="검토 사유" rows={3} value={reason} maxLength={2000} disabled={busy}
				onChange={event => setReason(event.target.value)}
				hint="거절하면 제출자에게 사유가 표시됩니다. 허용한 빌드는 워커가 다시 검사합니다." />
			{error && <p role="alert" className="field-error">{error}</p>}
			<div className="build-review__actions">
				<Button disabled={busy || !reason.trim() || (review.kind === 'WEBGL' && !entry)} onClick={() => void decide('APPROVED')}>허용</Button>
				<Button variant="danger" disabled={busy || !reason.trim()} onClick={() => void decide('REJECTED')}>거절</Button>
			</div>
		</div>
	);
}

function FileInventory({ files }: { files: BuildReview['inspection']['files'] }) {
	const [open, setOpen] = useState(false);
	const [filter, setFilter] = useState('');
	const [limit, setLimit] = useState(100);
	const query = filter.trim().toLowerCase();
	const matches = query ? files.filter(file => file.path.toLowerCase().includes(query)) : files;
	return (
		<details onToggle={event => setOpen(event.currentTarget.open)}>
			<summary>파일 목록 ({files.length.toLocaleString()})</summary>
			{open && <>
				{files.length > 100 && <TextField label="파일 경로 검색" type="search" value={filter}
					onChange={event => { setFilter(event.target.value); setLimit(100); }} />}
				{!matches.length && <p role="status">일치하는 파일이 없습니다.</p>}
				<ul>{matches.slice(0, limit).map(file => <li key={file.path}>{file.path} · {formatSize(file.bytes)}</li>)}</ul>
				{matches.length > limit && <Button variant="secondary" size="small" onClick={() => setLimit(limit + 100)}>더 보기</Button>}
			</>}
		</details>
	);
}
