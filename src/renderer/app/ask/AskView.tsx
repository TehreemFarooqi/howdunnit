import React, { useEffect, useRef } from 'react';
import type { NotesStatus, Settings } from '../../../shared/types';
import { AskBox } from '../../common/AskBox';
import { askBoxKey, askProjectId } from '../view-state';
import { MissingBanner } from '../home/MissingBanner';
import { AccountBanner } from '../account/AccountBanner';
import { isBlocked, type AccountView } from '../account/account-view';
import { chooseProject } from './choose';
import { useTypedLine } from './useTypedLine';
import { afterAccountBlockChange } from '../focus';

/**
 * The typed question view: the ask bar and the answer card for the active project. The shell keeps it mounted once shown and passes
 * `visible: false` while another view is current; the hidden attribute then takes it off screen and out of the reading order.
 */
export function AskView({
  settings,
  onHome,
  visible = true,
  projectId = null,
  onProject,
  onOpenSettings,
  statuses,
  account = 'off',
  onAccountRetry = () => undefined,
}: {
  settings: Settings;
  onHome: () => void;
  visible?: boolean;
  projectId?: string | null;
  onProject?: (projectId: string) => void;
  onOpenSettings?: () => void;
  statuses: Record<string, NotesStatus>;
  /** The account state: when the account cannot be used the view says so above the field, with the way forward, and the field waits. */
  account?: AccountView;
  onAccountRetry?: () => void | Promise<void>;
}): React.JSX.Element {
  // `statuses` are the ones Home shows, from the shell's one reader, so the flag for "no usable answers provider" is the one Home shows.
  // `projectId` is the project whose card opened the view; it wins over the settings, which may not have caught up yet.
  const shownId = askProjectId(settings.projects, settings.activeProjectId, projectId);
  const { pick, showSelect } = chooseProject(settings.projects, shownId);
  // A lone project with none active is the one to ask about: make it active so the rest of the app agrees.
  useEffect(() => {
    if (pick && visible) void window.howdunnit.projectSetActive(pick);
  }, [pick, visible]);
  const active = settings.projects.find((p) => p.id === (pick ?? shownId)) ?? null;
  const missing = active ? statuses[active.id] : undefined;
  const needs = missing?.needs ?? null;
  const accountBlock = isBlocked(account) ? account : null;
  const typed = useTypedLine(visible && account === 'ok');
  // A change in what the account allows starts a clean box (see askBoxKey), which drops focus if it was in the old one: it goes to the heading.
  const section = useRef<HTMLElement>(null);
  const seenBlock = useRef(accountBlock);
  useEffect(() => {
    if (seenBlock.current === accountBlock) return;
    seenBlock.current = accountBlock;
    const a = document.activeElement;
    const heading = section.current?.querySelector<HTMLElement>('[data-view-heading]') ?? null;
    const focus = a === null || a === document.body ? 'none' : a === heading ? 'heading' : 'other';
    // The banner's first button (Sign in when signed out), else the heading.
    if (visible && afterAccountBlockChange(focus) === 'banner')
      (section.current?.querySelector<HTMLElement>('[data-testid="account-banner"] button') ?? heading)?.focus();
  }, [accountBlock, visible]);
  return (
    <section className="app-ask" data-testid="ask-view" hidden={!visible} ref={section}>
      <div className="app-ask__column">
        <h1 className="display-m" tabIndex={-1} data-view-heading>
          Ask a question
        </h1>
        {settings.projects.length === 0 ? (
          <div className="app-ask__hint">
            <p data-testid="ask-hint">Connect a project on Home first.</p>
            <button className="hd-btn hd-btn--link" data-testid="ask-go-home" onClick={onHome}>
              Go to Home
            </button>
          </div>
        ) : (
          <>
            <div className="app-ask__project">
              {showSelect ? (
                <>
                  <label className="hd-label" htmlFor="ask-project">
                    Project
                  </label>
                  <select
                    id="ask-project"
                    className="hd-field"
                    data-testid="ask-project"
                    value={shownId ?? ''}
                    onChange={(e) => {
                      if (!e.target.value) return;
                      void window.howdunnit.projectSetActive(e.target.value);
                      onProject?.(e.target.value);
                    }}
                  >
                    {shownId === null && <option value="">Choose a project</option>}
                    {settings.projects.map((p) => (
                      <option key={p.id} value={p.id}>
                        {p.name}
                      </option>
                    ))}
                  </select>
                </>
              ) : (
                <p className="app-ask__name">
                  <span className="hd-label">Project</span> {settings.projects[0].name}
                </p>
              )}
              <button
                className="hd-btn hd-btn--link hd-btn--sm app-ask__back"
                data-testid="ask-back-home"
                onClick={onHome}
              >
                Back to Home
              </button>
            </div>
            {active === null && <p data-testid="ask-hint">Choose a project to ask about.</p>}
            {accountBlock !== null && (
              <AccountBanner block={accountBlock} onRetry={onAccountRetry} textId="ask-account-block" />
            )}
            {accountBlock === null && missing && needs !== null && (
              <MissingBanner
                needs={needs}
                provider={missing.keyProvider}
                onOpenSettings={onOpenSettings}
                textTestId="ask-key-missing"
                buttonTestId="ask-open-settings"
              />
            )}
            {/* keyed by project: switching project starts a fresh box and drops the old answer */}
            <AskBox
              key={askBoxKey(active?.id ?? null, accountBlock)}
              projectId={active?.id ?? null}
              disabled={needs !== null || accountBlock !== null}
              visible={visible}
              describedBy={accountBlock !== null ? 'ask-account-block' : undefined}
              note={typed.line}
              onAnswerEnd={typed.ended}
              idleHint="Ask in your own words. The answer shows where it came from."
            />
          </>
        )}
      </div>
    </section>
  );
}
