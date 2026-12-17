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
  homeAction = true,
}: {
  view: AppView;
  onHome: () => void;
  onToggleSettings: () => void;
  /** The prepare sheet is open: nothing in the header can be reached until it closes. */
  inert?: boolean;
  /** False on the welcome page, where going home leads nowhere: the logo is then only the mark, not a control. */
  homeAction?: boolean;
}): React.JSX.Element {
  return (
    <header className="app-header" inert={inert}>
      {homeAction ? (
        <button type="button" className="app-header__home" data-testid="go-home" onClick={onHome}>
          <Logo wordmark />
        </button>
      ) : (
        <span className="app-header__home app-header__home--static" data-testid="header-logo">
          <Logo wordmark />
        </span>
      )}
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
