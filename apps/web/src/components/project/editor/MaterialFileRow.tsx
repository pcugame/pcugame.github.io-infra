import * as DropdownMenu from '@radix-ui/react-dropdown-menu';
import type { ReactNode } from 'react';
import { IconDots, IconFile, IconMovie, IconPhoto, IconPackage, IconWorld } from '@tabler/icons-react';
import { StatusBadge, type StatusBadgeProps } from '../../ui';
import type { ProjectUploadKind } from '../../../lib/upload/project-files';

export type MaterialAction = { label: string; onClick: () => void; disabled?: boolean };
function FileMenu({ name, actions }: { name: string; actions: MaterialAction[] }) {
 return (
  <DropdownMenu.Root modal={false}>
   <DropdownMenu.Trigger className="btn btn--secondary btn--small material-file__more" aria-label={`${name} 더보기`}>
    <IconDots size={20} aria-hidden="true" />
   </DropdownMenu.Trigger>
   <DropdownMenu.Portal>
    <DropdownMenu.Content align="end" sideOffset={4} collisionPadding={8} loop
     className="material-file__menu-items" aria-label={`${name} 작업`}>
     {actions.map(action => (
      <DropdownMenu.Item key={action.label} disabled={action.disabled} onSelect={action.onClick}>
       {action.label}
      </DropdownMenu.Item>
     ))}
    </DropdownMenu.Content>
   </DropdownMenu.Portal>
  </DropdownMenu.Root>
 );
}

export function MaterialFileRow({ name, kind, size, status, error, failed, statusTone = failed ? 'danger' : 'neutral', icon, actions = [], primaryAction, children }: {
 name: string; kind: ProjectUploadKind; size?: number; status: string; error?: string | null; failed?: boolean; statusTone?: StatusBadgeProps['tone'];
 icon?: ReactNode; actions?: MaterialAction[]; primaryAction?: ReactNode; children?: ReactNode;
}) {
 const Icon = kind === 'VIDEO' ? IconMovie : kind === 'POSTER' || kind === 'IMAGE' ? IconPhoto : kind === 'GAME' ? IconPackage : kind === 'WEBGL' ? IconWorld : IconFile;
 return <div className="material-file" data-failed={failed || undefined}>
  <div className="material-file__icon">{icon ?? <Icon size={24} aria-hidden="true" />}</div>
  <strong className="material-file__name" title={name}>{name}</strong>
  <StatusBadge className="material-file__status" size="sm" tone={statusTone} role="status">{status}</StatusBadge>
  <div className="material-file__actions">{primaryAction}{actions.length > 0 && <FileMenu name={name} actions={actions} />}</div>
  {children && <div className="material-file__progress">{children}</div>}
  <details className="material-file__details"><summary>{error ? '실패 이유 · 파일 정보' : '파일 정보'}</summary><p>{name}</p><p>{size === undefined ? '크기 확인 중' : `${(size / 1024 / 1024).toFixed(2)} MB`}</p>{error && <p className="field-error">{error}</p>}</details>
 </div>;
}
