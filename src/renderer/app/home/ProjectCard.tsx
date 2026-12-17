import React from 'react';
import type { IndexProgress, NotesStatus, ProjectInfo } from '../../../shared/types';
import type { AccountBlock } from '../account/account-view';
import { ProjectCardView } from './ProjectCardView';
import { cardView } from './project-card';
import { useProjectActions } from './useProjectActions';

export interface ProjectCardProps {
  project: ProjectInfo;
  notes: NotesStatus | null;
  progress: IndexProgress | null;
  /** The status of this project failed to load on several polls in a row. */
  statusFailed?: boolean;
  /** The account cannot be used now: the card greys what needs answers and says why. */
  accountBlock?: AccountBlock | null;
  onChanged: () => void;
  /** Ask a question was pressed: the page opens the Ask view for this project. */
  onAsk: (projectId: string) => void;
  /** Open the prepare sheet for this project. The agreement is given there, never on the card. */
  onPrepare: (projectId: string) => void;
  /** Start meeting was pressed: the page shows the before-you-start screen for this project. */
  onStartMeeting?: (projectId: string, projectName: string) => void;
  /** A removal worked: the card is about to go, so the page takes focus. */
  onRemoved?: (projectId: string) => void;
}

export function ProjectCard({
  project: p,
  notes,
  progress,
  statusFailed = false,
  accountBlock = null,
  onChanged,
  onAsk,
  onPrepare,
  onStartMeeting = () => undefined,
  onRemoved,
}: ProjectCardProps): React.JSX.Element {
  const view = cardView(
    p,
    notes,
    progress && progress.projectId === p.id ? progress : null,
    statusFailed,
    Date.now(),
    accountBlock,
  );
  const { ui, on, refs } = useProjectActions({
    project: p,
    notes,
    view,
    onChanged,
    onAsk,
    onPrepare,
    onStartMeeting,
    onRemoved,
  });
  return <ProjectCardView project={p} notes={notes} view={view} ui={ui} on={on} refs={refs} />;
}
