import { UploadFileRows } from '../../components/common/UploadFileRows';
import { useQuery } from '@tanstack/react-query';
import { getDirectAssetUploadStatus } from '../../lib/api/game-upload';
import { useCallback } from 'react';
import { ProjectUploadDialog } from '../../components/common/ProjectUploadDialog';
import { Button } from '../../components/ui';
import { getApiErrorMessage } from '../../lib/api';
import { SubmissionUploadProgress } from './SubmissionUploadProgress';
import { studioFileGroups } from './studio/fileGroups';
import type { useProjectSubmissionForm } from './useProjectSubmissionForm';
import type { SubmissionFilesState } from './useSubmissionFiles';

export function SubmissionUploadDialog({ submission, files, title }: {
 submission: ReturnType<typeof useProjectSubmissionForm>; files: SubmissionFilesState; title: string;
}) {
 const { createdProjectId, finalizeIfReady, submissionItems, showGameProgress, isSubmitting } = submission;
 const missingNames = submissionItems.filter(item => item.sessionId && !submission.createdSubmission?.fileNames?.[item.slot]);
 const recoveredNames = useQuery({
  queryKey: ['submission-file-names', createdProjectId, missingNames.map(item => item.sessionId)],
  enabled: showGameProgress && missingNames.length > 0,
  staleTime: Infinity,
  retry: false,
  queryFn: async ({ signal }) => {
   const results = await Promise.allSettled(missingNames.map(async item => {
    const status = await getDirectAssetUploadStatus(item.sessionId!, signal);
    return [item.slot, status.originalName] as const;
   }));
   return Object.fromEntries(results.flatMap(result => result.status === 'fulfilled' && result.value[1] ? [result.value] : []));
  },
 });
 const fileNames = { ...recoveredNames.data, ...submission.createdSubmission?.fileNames };
 const onComplete = useCallback(() => {
  if (createdProjectId !== null) void finalizeIfReady(createdProjectId);
 }, [createdProjectId, finalizeIfReady]);
 const error = submission.submissionError ?? submission.submitMutation.error;
 const selectedNames = [files.posterFile, files.gameFile, files.webglFile, ...files.videoFiles, ...files.imageFiles, ...files.documentFiles, ...files.attachmentFiles].flatMap(file => file ? [file.name] : []);
 const completed = submissionItems.filter(item => item.state === 'READY').length;
 if (!isSubmitting && !showGameProgress) return null;
 return <ProjectUploadDialog open={isSubmitting || showGameProgress} busy={isSubmitting || (showGameProgress && !submission.waitingForReview)}
  title={createdProjectId === null ? '업로드 준비 중' : '파일 업로드'}
  description={`${title || '작품'} · 입력 정보와 완료된 파일은 저장됩니다. 공개 선택 시 필수 조건 검증 후 공개됩니다.`}
  completed={completed} total={createdProjectId === null ? selectedNames.length : submissionItems.length}
  actions={showGameProgress && <Button variant="danger" size="small" onClick={() => void submission.cancelSubmission()}>전체 업로드 중단</Button>}>
    {submission.waitingForReview && <>
   <p role="status">파일 전송이 끝났습니다. 운영자 검토가 끝나면 작품 편집 화면에서 제출을 마칠 수 있습니다.</p>
   <Button variant="secondary" onClick={submission.goToEdit}>작품 편집으로 돌아가기</Button>
  </>}
  {showGameProgress && selectedNames.length === 0 && submissionItems.some(item => item.state !== 'READY' && item.state !== 'VERIFYING') && <p className="project-upload-dialog__recovery">업로드가 중단되었습니다. ‘파일 선택’을 누르고 동일한 파일을 다시 선택해 주세요.</p>}
  {error != null && <div className="error-box error-box__message" role="alert">{getApiErrorMessage(error)}</div>}
  {submission.canRetryStatus && <Button disabled={submission.isFinalizing} onClick={() => void submission.retryStatus()}>제출 상태 다시 확인</Button>}
  {error != null && createdProjectId !== null && <Button variant="secondary" onClick={submission.goToEdit}>작품에서 수정·재시도</Button>}
  {createdProjectId === null ? <><UploadFileRows names={selectedNames} /><p className="field-hint" role="status">작품 정보를 저장하고 있습니다.</p></> : <>
   <SubmissionUploadProgress zone="poster" projectId={createdProjectId} fileNames={fileNames} files={files} items={submissionItems} onUploadChange={submission.onUploadChange} onComplete={onComplete} />
   {studioFileGroups.map(group => <SubmissionUploadProgress key={group.id} zone="files" group={group} projectId={createdProjectId} fileNames={fileNames} files={files} items={submissionItems} onUploadChange={submission.onUploadChange} onComplete={onComplete} />)}
   {completed === submissionItems.length && <p className="field-hint" role="status">파일 검증이 끝났습니다. 작품 등록을 마무리하고 있습니다.</p>}
  </>}
 </ProjectUploadDialog>;
}
