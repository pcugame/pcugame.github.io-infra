export const TEMPORARY_POSTER_TEXT = '임시로 생성한 포스터입니다.';

interface Props {
  variant?: 'standalone' | 'card';
}

export function TemporaryPosterInfo({ variant = 'standalone' }: Props) {
  const className = `temp-poster-info temp-poster-info--${variant}`;
  const tooltip = <span className="temp-poster-info__tooltip" aria-hidden="true">{TEMPORARY_POSTER_TEXT}</span>;
  if (variant === 'card') {
    return (
      <span className={className} role="note" aria-label={TEMPORARY_POSTER_TEXT}>
        <span className="temp-poster-info__badge" aria-hidden="true">i</span>
        {tooltip}
      </span>
    );
  }
  return (
    <button type="button" className={className} aria-label={TEMPORARY_POSTER_TEXT}>
      <span className="temp-poster-info__badge" aria-hidden="true">i</span>
      {tooltip}
    </button>
  );
}
