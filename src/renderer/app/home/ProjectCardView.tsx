import React, { useId } from 'react';
import { computerWord } from '../../../shared/platform';
import type { CatchUpResult, NotesStatus, ProjectInfo } from '../../../shared/types';
import { rendererPlatform } from '../../common/host-platform';
import { Icon, Mark } from '../../common/design/Icon';
import { summaryLines } from './coverage-lines';
import { ProgressRows } from './ProgressRows';
import {
  builtDateOf,
  catchUpLine,
  catchUpTick,
  liveText,
  isNeutralNeed,
  needsCardLine,
  stopButton,
  type CardView,
  type CatchUpClick,
  type ConfirmState,
  type FixKind,
  type StopKind,
} from './project-card';

const FIX_TESTID: Record<FixKind, string> = {
  'catch-up': 'catch-up',
  continue: 'continue-preparing',
  history: 'read-rest',
  prepare: 'prepare-notes',
  read: 'read-project', // not 'prepare-project': that id is the sheet's primary button, and the sheet opens over this card
};

const QUESTION: Record<Exclude<ConfirmState, 'idle'>, { yesId: string; yes: string; noId: string; no: string }> = {
  remove: {
    yesId: 'remove-project-yes',
    yes: 'Yes, remove it',
    noId: 'remove-project-no',
    no: 'Keep it',
  },
};

function removeQuestion(platform: string): { text: string; yesId: string; yes: string; noId: string; no: string } {
  return {
    ...QUESTION.remove,
    text: `Remove this project? Its notes and index are deleted from this ${computerWord(platform)}. The folder is not touched.`,
  };
}

/** What the card keeps between renders; the view draws it and decides nothing. */
export interface CardUi {
  menuOpen: boolean;
  confirm: ConfirmState;
  coverageOpen: boolean;
  /** The last failed action's sentence, or null. */
  error: string | null;
  /** An action is running: the controls that start another wait. */
  working: boolean;
  /** What the last catch-up found and did, and the build result seen at the click. */
  catchUp: CatchUpResult | null;
  click: CatchUpClick | undefined;
  /** The Stop that was pressed; Stop shows Stopping only while the card still offers that kind. */
  stopping: StopKind | null;
}

export const IDLE_CARD_UI: CardUi = {
  menuOpen: false,
  confirm: 'idle',
  coverageOpen: false,
  error: null,
  working: false,
  catchUp: null,
  click: undefined,
  stopping: null,
};

export interface CardHandlers {
  toggleMenu(): void;
  showCoverage(): void;
  askRemove(): void;
  confirmYes(): void;
  confirmNo(): void;
  fix(kind: FixKind): void;
  stop(): void;
  /** Focus entered or left an element of the card. */
  focusIn(target: HTMLElement): void;
  focusOut(target: HTMLElement): void;
  ask(): void;
  startMeeting(): void;
  keyDown(e: React.KeyboardEvent): void;
}

export interface CardRefs {
  heading: React.RefObject<HTMLHeadingElement | null>;
  menu: React.RefObject<HTMLDivElement | null>;
  menuButton: React.RefObject<HTMLButtonElement | null>;
  confirm: React.RefObject<HTMLDivElement | null>;
}

export interface ProjectCardViewProps {
  project: ProjectInfo;
  notes: NotesStatus | null;
  view: CardView;
  ui: CardUi;
  on: CardHandlers;
  refs?: Partial<CardRefs>;
}

export function ProjectCardView({ project: p, notes, view, ui, on, refs }: ProjectCardViewProps): React.JSX.Element {
  const questionId = useId();
  const listId = `card-menu-list-${p.id}`;
  const keyLineId = `card-key-${p.id}`;
  /** The three controls that are disabled for want of a key point at the line that says so. */
  const describedBy = view.keyMissing !== null ? keyLineId : undefined;
  const whyLineId = view.fixSaysWhy ? `card-why-${p.id}` : undefined;
  const catchUpText = catchUpLine(ui.catchUp, notes, builtDateOf(view.facts), ui.click);
  const finished = catchUpText !== null && catchUpTick(ui.catchUp, notes, ui.click);
  const { fix } = view;
  const question = ui.confirm === 'idle' ? null : removeQuestion(rendererPlatform());

  // Stop is quiet: the page has one primary button and it is Start meeting. It is drawn in one place, the card's foot, so it stays mounted from reading to ready.
  const stopView = view.stop ? stopButton(view.stop, p.name, ui.stopping === view.stop) : null;
  const footText = view.background ? (
    <p className="body-s hd-muted project-card__foot-text" data-testid="progress-background">
      {view.background}
    </p>
  ) : null;

  return (
    <article
      className="hd-card project-card"
      data-testid="project-card"
      onKeyDown={on.keyDown}
      onFocus={(e) => on.focusIn(e.target)}
      onBlur={(e) => on.focusOut(e.target)}
    >
      <div className="project-card__top">
        <span
          className={view.status === 'ready' || view.status === 'history-left' ? 'hd-label hd-label--edge' : 'hd-label'}
          data-testid="card-status"
        >
          {view.statusText}
        </span>
        <div className="project-card__menu" ref={refs?.menu}>
          <button
            ref={refs?.menuButton}
            className="hd-iconbtn"
            data-testid="card-menu"
            aria-expanded={ui.menuOpen}
            aria-controls={listId}
            onClick={on.toggleMenu}
          >
            <Icon name="more" title="Project menu" />
          </button>
          {ui.menuOpen && (
            <div className="project-card__list" id={listId}>
              {view.menu.whatWasRead && (
                <button data-testid="menu-coverage" onClick={on.showCoverage}>
                  What was read
                </button>
              )}
              {view.menu.remove && (
                <button data-testid="remove-project" onClick={on.askRemove}>
                  Remove project
                </button>
              )}
            </div>
          )}
        </div>
      </div>

      {/* Announced when the status changes by itself. The progress line is not in it: it changes every second. */}
      <span className="hd-visually-hidden" role="status" aria-live="polite" data-testid="card-live">
        {liveText(view, catchUpText)}
      </span>

      <h2 className="title hd-focus" tabIndex={-1} ref={refs?.heading}>
        {p.name}
      </h2>
      <p className="hd-path" data-testid="project-path">
        {p.path}
      </p>
      {view.facts && (
        <p className="body-s" data-testid="project-facts">
          {view.facts}
        </p>
      )}
      {view.stoppedLine &&
        (view.stoppedLine.error ? (
          <p className="body-s hd-error project-card__error project-card__stopped" data-testid="card-stopped">
            <Mark kind="cross" size={14} />
            <span>{view.stoppedLine.text}</span>
          </p>
        ) : (
          <p className="body-s hd-muted project-card__stopped" id={whyLineId} data-testid="card-stopped">
            {view.stoppedLine.text}
          </p>
        ))}
      {catchUpText && (
        <p className="body-s hd-label catch-up-result" data-testid="catch-up-result">
          {finished && <Mark kind="tick" size={14} />}
          <span>{catchUpText}</span>
        </p>
      )}
      {view.progress && <ProgressRows view={view.progress} />}
      {(footText || stopView) && (
        <div className="project-card__foot">
          {footText}
          {stopView && (
            <button
              className="hd-btn hd-btn--secondary hd-btn--sm project-card__stop"
              data-testid={view.stop === 'index' ? 'cancel-index' : 'stop-build'}
              aria-label={stopView.ariaLabel}
              disabled={stopView.disabled}
              onClick={on.stop}
            >
              {stopView.label}
            </button>
          )}
        </div>
      )}
      {view.reason && (
        <p className="body-s hd-error project-card__error" role="alert" data-testid="card-blocked">
          <Mark kind="cross" size={14} />
          <span>{view.reason}</span>
        </p>
      )}
      {view.keyMissing !== null && view.keyNeeds !== null && (
        // Short on purpose: Home's one banner names the provider and has the button. The disabled controls point at this line.
        <p
          className={`body-s project-card__error ${isNeutralNeed(view.keyNeeds) ? 'hd-muted' : 'hd-error'}`}
          id={keyLineId}
          data-testid="card-key-missing"
        >
          {!isNeutralNeed(view.keyNeeds) && <Mark kind="cross" size={14} />}
          <span>{needsCardLine(view.keyNeeds)}</span>
        </p>
      )}
      {view.blocked && (
        <p className="body-s hd-muted" data-testid={view.reason ? 'card-blocked-note' : 'card-blocked'}>
          {view.blocked}
        </p>
      )}
      {/* The line names the catch-up. A stopped card that offers Continue preparing instead says why it stopped, and leaves the line out. */}
      {notes?.staleNote && !(view.status === 'stopped' && view.fix?.kind === 'continue') && (
        <p className="body-s hd-muted" data-testid="notes-stale-note">
          {notes.staleNote}
        </p>
      )}
      {ui.error && (
        <p className="body-s hd-error project-card__error" role="alert" data-testid="card-error">
          <Mark kind="cross" size={14} />
          <span>{ui.error}</span>
        </p>
      )}

      {ui.coverageOpen && p.summary && (
        <ul className="project-card__coverage" data-testid="coverage">
          {summaryLines(p.summary).map((line) => (
            <li key={line}>{line}</li>
          ))}
        </ul>
      )}

      {question ? (
        <div className="project-card__confirm" role="group" aria-labelledby={questionId} ref={refs?.confirm}>
          <p id={questionId} className="body-s">
            {question.text}
          </p>
          <div className="project-card__actions">
            <button
              className="hd-btn hd-btn--secondary hd-btn--sm"
              data-testid={question.yesId}
              disabled={ui.working}
              onClick={on.confirmYes}
            >
              {question.yes}
            </button>
            <button
              className="hd-btn hd-btn--link hd-btn--sm"
              data-testid={question.noId}
              data-autofocus="true"
              onClick={on.confirmNo}
            >
              {question.no}
            </button>
          </div>
        </div>
      ) : view.start === 'start' || fix || view.ask ? (
        <div className="project-card__actions">
          {view.start === 'start' && (
            // Opens the before-you-start screen. Nothing starts here: the agreement is given there.
            <button
              className="hd-btn hd-btn--primary"
              data-testid="start-meeting"
              aria-label={`Start meeting for ${p.name}`}
              aria-describedby={describedBy}
              disabled={view.startDisabled || ui.working}
              onClick={on.startMeeting}
            >
              Start meeting
            </button>
          )}
          {fix && (
            <button
              className="hd-btn hd-btn--secondary"
              data-testid={FIX_TESTID[fix.kind]}
              aria-label={fix.ariaLabel}
              aria-describedby={describedBy ?? whyLineId}
              disabled={fix.disabled || ui.working}
              onClick={() => on.fix(fix.kind)}
            >
              {fix.label}
            </button>
          )}
          {view.ask && (
            <button
              className="hd-btn hd-btn--link"
              data-testid="ask-project-link"
              aria-label={`Ask a question about ${p.name}`}
              aria-describedby={describedBy}
              disabled={view.askDisabled || ui.working}
              onClick={on.ask}
            >
              Ask a question
            </button>
          )}
        </div>
      ) : null}
    </article>
  );
}
