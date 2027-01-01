import { ProjectAwards } from '../components/project/AwardBadge';
import { useViewerKey } from '../lib/query';
import { useParams, Link } from 'react-router-dom';
import { useQuery } from '@tanstack/react-query';
import { publicApi } from '../lib/api';
import { queryKeys } from '../lib/query';
import { LoadingSpinner, ErrorMessage, ResponsiveImage } from '../components/common';
import { ProjectActions, ProjectAttachments, ProjectPublicMeta, ProjectVideo } from '../components/project';
import { getVideoLabel } from '../lib/video-label';
import { TemporaryPosterInfo } from '../components/project/TemporaryPosterInfo';

export default function ProjectDetailPage() {
 const viewerKey = useViewerKey();
  const { year: yearParam, slug, projectId } = useParams<{
    year?: string;
    slug?: string;
    projectId?: string;
  }>();

  const year = yearParam ? Number(yearParam) : undefined;
  const idOrSlug = slug ?? projectId ?? '';
  const numericId = projectId ? Number(projectId) : NaN;

  const { data: project, isLoading, error, refetch } = useQuery({
    queryKey: slug && year
      ? viewerKey(queryKeys.projectDetail(year, slug))
      : viewerKey(queryKeys.projectDetailById(numericId)),
    queryFn: () => publicApi.getProjectDetail(
      !isNaN(numericId) ? numericId : idOrSlug,
      year,
    ),
    enabled: !!idOrSlug,
  });

  if (isLoading) return <LoadingSpinner />;
  if (error) return <ErrorMessage error={error} onReset={() => refetch()} />;
  if (!project) return null;

  const galleryImages = project.images.filter((img) => img.kind === 'IMAGE');
  const projectVideos = project.videos?.length
    ? project.videos
    : project.video
      ? [project.video]
      : [];

  return (
    <div className="project-detail">
      {/* 뒤로가기 */}
      {year && (
        <Link to={`/years/${year}`} className="back-link">
          &larr; {year}년 목록으로
        </Link>
      )}

      <h1>
        {project.title}
      </h1>

      <ProjectAwards awards={project.awards} />

      <ProjectPublicMeta githubUrl={project.githubUrl} externalLinks={project.externalLinks} platforms={project.platforms} hardwareRequirements={project.hardwareRequirements} />

      {/* 참여 학생 */}
      <section className="project-detail__members">
        <h3>참여 학생</h3>
        <ul>
          {project.members.map((m) => (
            <li key={m.id}>
              {m.name} <small>({m.studentId})</small>
            </li>
          ))}
        </ul>
      </section>

      {/* 요약 */}
      {project.summary && (
        <section className="project-detail__summary">
          <p>{project.summary}</p>
        </section>
      )}

      {/* 포스터 */}
      {project.poster && (
        <section className="project-detail__poster">
          <ResponsiveImage
            image={project.poster}
            alt={`${project.title} 포스터`}
            sizes="(max-width: 768px) 100vw, 960px"
            decoding="async"
          />
          {project.poster?.isTemporaryPoster && <TemporaryPosterInfo />}
        </section>
      )}

      {/* 상세 설명 */}
      {project.description && (
        <section className="project-detail__description">
          <h3>상세 설명</h3>
          <div className="prose">{project.description}</div>
        </section>
      )}

      {/* 영상 */}
      {projectVideos.length > 0 && (
        <section className="project-detail__video">
          <h3>영상</h3>
		  {projectVideos.map((video, index) => (
			<div key={video.assetId ?? video.url ?? index} className="project-detail__video-item">
			  <h4>{getVideoLabel(video, index)}</h4>
              <ProjectVideo
                video={video}
                poster={project.poster}
                title={project.title}
              />
            </div>
          ))}
        </section>
      )}

      {/* 이미지 갤러리 */}
      {galleryImages.length > 0 && (
        <section className="project-detail__gallery">
          <h3>스크린샷</h3>
          <div className="gallery-grid">
            {galleryImages.map((img) => (
              <ResponsiveImage
                key={img.id}
                image={img.image}
                alt="게임 스크린샷"
                sizes="(max-width: 768px) 100vw, 50vw"
                loading="lazy"
                decoding="async"
              />
            ))}
          </div>
        </section>
      )}

      {(project.gameDownloadUrl || project.webglUrl) && (
        <section className="project-detail__download">
          <h3>게임 실행</h3>
          <ProjectActions
            projectId={project.id}
            gameDownloadUrl={project.gameDownloadUrl}
            webglUrl={project.webglUrl}
            webglPlayUrl={project.webglPlayUrl}
          />
        </section>
      )}
      <ProjectAttachments attachments={project.attachments} className="project-detail__attachments" />
    </div>
  );
}
