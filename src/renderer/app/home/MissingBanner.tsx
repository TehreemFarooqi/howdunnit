import React from 'react';
import type { NotesNeeds } from '../../../shared/types';
import { Mark } from '../../common/design/Icon';
import { needsBannerLine } from './project-card';

/**
 * The one banner for "no usable answers provider": the sentence in the error style with the cross, and the small secondary Open Settings button.
 * Home shows it once for every project, and the Ask view shows it above its field, so both say the same thing the same way.
 */
export function MissingBanner({
  needs,
  provider,
  onOpenSettings,
  textTestId,
  buttonTestId,
}: {
  needs: NotesNeeds;
  provider: string;
  onOpenSettings?: () => void;
  textTestId: string;
  buttonTestId: string;
}): React.JSX.Element {
  return (
    <div className="home__key">
      <p className="body-s hd-error home__key-text" role="alert" data-testid={textTestId}>
        <Mark kind="cross" size={14} />
        <span>{needsBannerLine(needs, provider)}</span>
      </p>
      <button
        type="button"
        className="hd-btn hd-btn--secondary hd-btn--sm"
        data-testid={buttonTestId}
        onClick={onOpenSettings}
      >
        Open Settings
      </button>
    </div>
  );
}
