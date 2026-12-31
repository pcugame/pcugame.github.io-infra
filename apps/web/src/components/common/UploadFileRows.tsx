import { StatusBadge } from '../ui';
import { useContext, useEffect, useId, type ReactNode } from 'react';
import { UploadProgressReporter } from '../../lib/upload/linearPresentation';

export function UploadFileRows({ names, completed = 0, percent = 0, phase = 'idle', actions }: {
 names: string[]; completed?: number; percent?: number; phase?: string; actions?: ReactNode;
}) {
 const report = useContext(UploadProgressReporter);
 const id = useId();
 const ready = phase === 'ready' || phase === 'completed';
 const safePercent = phase === 'verifying' || phase === 'review' ? 100 : Number.isFinite(percent) ? Math.max(0, Math.min(100, percent)) : 0;
 const sum = ready ? names.length * 100 : Math.min(completed, names.length) * 100 + (completed < names.length ? safePercent : 0);
 useEffect(() => { report?.(id, { loaded: 0, count: names.length, percent: sum }); }, [report, id, sum, names.length]);
 useEffect(() => () => { report?.(id, null); }, [report, id]);
 return <div className="upload-file-rows">{names.map((name, index) => {
  const done = index < completed || ready;
  const current = index === completed;
  const recoverable = current && (phase === 'error' || phase === 'idle' || phase === 'review');
  return <div className="upload-file-row" key={`${index}:${name}`}>
   <span className="upload-file-row__name" title={name}>{name}</span>
   <StatusBadge size="sm" tone={done ? 'success' : current && phase === 'error' ? 'danger' : current && phase === 'review' ? 'warning' : current && (phase === 'uploading' || phase === 'verifying') ? 'info' : 'neutral'}>{done ? '완료' : current && phase === 'review' ? '검토 대기' : current && phase === 'verifying' ? '검증 중' : current && phase === 'uploading' ? '전송 중' : phase === 'error' && current ? '실패' : '대기'}</StatusBadge>
   {recoverable && actions}
  </div>;
 })}</div>;
}
