import React from 'react';
import type { AppView } from '../../shared/types';
import { Icon } from '../common/design/Icon';
import { Logo } from '../common/design/Logo';

/** The title bar of the main window: logo and wordmark on the left, Settings on the right. It is also the drag region. */
export function Header({
  view,
  onHome,
  onToggleSettings,
  inert = false,
}: {
  view: AppView;
  onHome: () => void;
  onToggleSettings: () => void;
  /** The prepare sheet is open: nothing in the header can be reached until it closes. */
  inert?: boolean;
}): React.JSX.Element {
  return (
    <header className="app-header" inert={inert}>
      <button type="button" className="app-header__home" data-testid="go-home" onClick={onHome}>
        <Logo wordmark />
      </button>
      {view !== 'setup' && (
        <button
          type="button"
          className="hd-iconbtn"
          data-testid="open-settings"
          aria-label="Settings"
          aria-pressed={view === 'settings'}
          onClick={onToggleSettings}
        >
          <Icon name="settings" />
        </button>
      )}
    </header>
  );
}
