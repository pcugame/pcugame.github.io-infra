import { DialogFrame, DialogHeader, DialogBody, DialogFooter, DialogTitle, DialogDescription, ProgressBar } from '../ui';
import { LinearUploadContext, UploadProgressReporter, type UploadByteProgress } from '../../lib/upload/linearPresentation';
import { useCallback, useEffect, useState, type ReactNode } from 'react';
import { claimUploadPresentation } from '../../lib/upload/presentation';
import { usePreventWindowClose } from './usePreventWindowClose';

/** Children stay mounted across visibility changes so retries keep their upload owner. */
export function ProjectUploadDialog({ open, title, description, completed, total, busy, children, actions }: {
 open: boolean; title: string; description: string; completed: number; total: number;
 busy: boolean; children: ReactNode; actions?: ReactNode;
}) {
 const [progress, setProgress] = useState<Record<string, UploadByteProgress>>({});
 const report = useCallback((id: string, value: UploadByteProgress | null) => setProgress(previous => {
  if (value === null && !(id in previous) || JSON.stringify(value) === JSON.stringify(previous[id])) return previous;
  const next = { ...previous };
  if (value === null) delete next[id]; else next[id] = value;
  return next;
 }), []);
 const values = Object.values(progress);
 const known = values.reduce((sum, value) => sum + value.count, 0) === total && values.every(value => value.total !== undefined);
 const totalBytes = values.reduce((sum, value) => sum + (value.total ?? 0), 0);
 const percent = known && totalBytes > 0 ? Math.min(100, Math.floor(values.reduce((sum, value) => sum + Math.min(value.loaded, value.total ?? 0), 0) / totalBytes * 100)) : undefined;
 const displayPercent = percent === 100 && values.some(value => value.percent < value.count * 100) ? 99 : percent;
 usePreventWindowClose(open && busy);
 useEffect(() => {
  if (open) return claimUploadPresentation();
 }, [open]);
 return <DialogFrame keepMounted open={open} size="sm" className="project-upload-dialog">
  <DialogHeader>
   <DialogTitle data-dialog-focus tabIndex={-1}>{title}</DialogTitle>
   <span className="project-upload-dialog__count" aria-label="파일 검증 완료">{displayPercent === undefined ? '크기 확인 중' : `${displayPercent}%`} · 검증 완료 {completed} / {total}</span>
   <ProgressBar size="sm" className="project-upload-dialog__progress" aria-label="전체 파일 업로드 진행률" max={100} value={displayPercent} />
   <DialogDescription className="sr-only">{description}</DialogDescription>
  </DialogHeader>
  <LinearUploadContext.Provider value={true}><UploadProgressReporter.Provider value={report}><DialogBody className="project-upload-dialog__body">{children}</DialogBody></UploadProgressReporter.Provider></LinearUploadContext.Provider>
  {actions && <DialogFooter>{actions}</DialogFooter>}
 </DialogFrame>;
}
