import { awardStyle, awardTone, orderedAwards } from './awardTone';
import { AwardBadge } from './AwardBadge';
import { useEffect, useRef } from 'react';
import { isTemporaryPosterName } from '@pcu/contracts';
import type { PublicProjectCard } from '../../contracts';
import { TemporaryPosterInfo } from './TemporaryPosterInfo';
import { ResponsiveImage } from '../common';

interface Props {
  project: Pick<PublicProjectCard, 'slug' | 'title' | 'summary' | 'poster' | 'members' | 'awards'>;
  localPoster?: File | null;
  year: number;
  onSelect?: (slug: string) => void;
}

function LocalCardPoster({ file, title }: { file: File; title: string }) {
  const image = useRef<HTMLImageElement>(null);
  useEffect(() => {
    const url = URL.createObjectURL(file);
    if (image.current) image.current.src = url;
    return () => URL.revokeObjectURL(url);
  }, [file]);
  return <img ref={image} alt={`${title} 포스터`} decoding="async" />;
}

export function ProjectCard({ project, onSelect, localPoster }: Props) {
  const isTemporary = localPoster ? isTemporaryPosterName(localPoster.name) : Boolean(project.poster?.isTemporaryPoster);
  return (
    <button
      type="button"
      className="archive-card" style={awardStyle(orderedAwards(project.awards)[0])} data-award-tone={project.awards?.length ? awardTone(orderedAwards(project.awards)[0]) : undefined}
      onClick={() => onSelect?.(project.slug)}
    >
      <div className="archive-card__image">
        {localPoster ? (
          <LocalCardPoster file={localPoster} title={project.title} />
        ) : project.poster ? (
          <ResponsiveImage
            image={project.poster}
            alt={`${project.title} 포스터`}
            sizes="(max-width: 640px) 46vw, (max-width: 1100px) 30vw, 280px"
            loading="eager"
            decoding="async"
          />
        ) : (
          <div className="archive-card__placeholder" aria-hidden="true">
            <span>{project.title.charAt(0)}</span>
          </div>
        )}
        {isTemporary && <TemporaryPosterInfo variant="card" />}
      </div>
      <div className="archive-card__body">
        {Boolean(project.awards?.length) && (
          <span className="archive-card__awards" role="group" aria-label="수상 내역">
            {orderedAwards(project.awards).map(award => <AwardBadge key={award.id} award={award} />)}
          </span>
        )}
        <div className="archive-card__title-wrap">
          <h3 className="archive-card__title">{project.title}</h3>
        </div>
        <p className="archive-card__summary">{project.summary}</p>
        <div className="archive-card__footer">
          <div className="archive-card__members">
            {project.members.slice(0, 2).map((m) => (
              <span key={m.studentId ?? m.name} className="archive-card__member-pill">
                {m.studentId ? `${m.studentId} ${m.name}` : m.name}
              </span>
            ))}
            {project.members.length > 2 && (
              <span className="archive-card__member-pill archive-card__member-pill--more">
                +{project.members.length - 2}
              </span>
            )}
          </div>
        </div>
      </div>
    </button>
  );
}
