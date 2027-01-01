import React, { useRef } from 'react';
import { Icon } from '../../common/design/Icon';
import { STATUS_WORKING } from '../../common/ask-state';
import type { SourceName } from '../../../shared/audio';
import type { BarView, SourceControlView } from '../bar-view';
import { HeardLine } from './HeardLine';

export interface BarProps {
  view: BarView;
  /** How long the meeting has run, as `m:ss`. */
  elapsed: string;
  /** The Answer shortcut as a person reads it. */
  accelerator: string;
  expanded: boolean;
  menuOpen: boolean;
  /** The typed question field is open. */
  typing: boolean;
  question: string;
  /** An answer is being written: a typed question waits for it. */
  answering: boolean;
  onToggleExpanded: () => void;
  onMenu: () => void;
  /** Turn the bar into the tile. */
  onCollapse: () => void;
  /** The collapse shortcut as a person reads it, for the button's title. */
  collapseKey: string;
  onAnswer: () => void;
  onAskToggle: () => void;
  onQuestion: (value: string) => void;
  onSubmit: () => void;
  onCloseInput: () => void;
  onEnd: () => void;
  /** "Go on listening", offered while the meeting is paused. */
  onGoOn: () => void;
  /** Which device menu is open: the microphone's, the PC audio's, or none. */
  devicePanel: SourceName | null;
  /** A press on a source's control: off if it is on, otherwise it tries again. */
  onSource: (name: SourceName) => void;
  /** A press on a source's menu button. */
  onDevicePanel: (name: SourceName) => void;
  deviceButtonRefs?: Partial<Record<SourceName, React.Ref<HTMLButtonElement>>>;
  inputRef?: React.Ref<HTMLInputElement>;
  menuButtonRef?: React.Ref<HTMLButtonElement>;
}

/** The listening dot: drawn only while audio is captured. The state word next to it (or the tile's name) says it in words. */
export function LiveDot(): React.JSX.Element {
  return <span className="bar-live" data-testid="bar-live" aria-hidden="true" />;
}

/** The three blocks of the level meter, lit up to `level`. It carries no information a screen reader needs. */
export function Meter({ level }: { level: number }): React.JSX.Element {
  return (
    <span className="bar-level" data-testid="bar-level" data-level={level} aria-hidden="true">
      {[1, 2, 3].map((n) => (
        <span key={n} className={`bar-level__block${level >= n ? ' is-lit' : ''}`} />
      ))}
    </span>
  );
}

/**
 * Says the pause to a screen reader, once. The page keeps it in place whether it draws the bar or the tile, so that the line is
 * added to a status that is already there and is not read again when the bar changes shape.
 */
export function PauseAnnouncer({ line }: { line: string | null }): React.JSX.Element {
  return (
    <span className="hd-visually-hidden" role="status">
      {line}
    </span>
  );
}

/**
 * One audio control and the small menu button on its right. Pressing the control switches that source off or on (or tries it again
 * after a failure); the menu button opens the list of devices. Off and unavailable are drawn crossed; `data-state` is the state.
 */
function SourceControl({
  name,
  view,
  open,
  onPress,
  onMenu,
  menuRef,
  keepFocus,
}: {
  name: SourceName;
  view: SourceControlView;
  open: boolean;
  onPress: () => void;
  onMenu: () => void;
  menuRef?: React.Ref<HTMLButtonElement>;
  keepFocus: (e: React.MouseEvent) => void;
}): React.JSX.Element {
  const icon = name === 'pc' ? (view.crossed ? 'speaker-off' : 'speaker') : view.crossed ? 'mic-off' : 'mic';
  return (
    <span className="bar-source bar-nodrag" data-source={name}>
      <button
        type="button"
        className="hd-iconbtn bar-source__main"
        data-testid={`${name}-control`}
        data-state={view.state}
        aria-label={view.name}
        title={view.title}
        disabled={view.disabled}
        aria-busy={view.busy}
        onMouseDown={keepFocus}
        onClick={onPress}
      >
        <Icon name={icon} size={18} />
      </button>
      <button
        type="button"
        ref={menuRef}
        className="hd-iconbtn bar-source__more"
        data-testid={`${name}-menu-button`}
        aria-label={view.menuLabel}
        title={view.menuLabel}
        aria-expanded={open}
        disabled={view.menuDisabled}
        onClick={onMenu}
      >
        <Icon name="chevron-down" size={14} />
      </button>
    </span>
  );
}

/**
 * The two rows of the meeting bar. Every control is `bar-nodrag`; the rest of the bar is the drag region. The buttons keep the
 * focus where it is on press (the bar must never take it from the call, and the typed field closes when it loses it).
 */
export function Bar(p: BarProps): React.JSX.Element {
  const { view } = p;
  const keepFocus = (e: React.MouseEvent): void => e.preventDefault();
  const askButton = useRef<HTMLButtonElement>(null);
  return (
    <div className="bar" data-testid="bar">
      <div className="bar-row">
        <Meter level={view.level} />
        {view.capturing && <LiveDot />}
        <span className="bar-state" data-testid="meeting-status" role="status">
          {view.stateWord}
        </span>
        <SourceControl
          name="pc"
          view={view.pc}
          open={p.devicePanel === 'pc'}
          onPress={() => p.onSource('pc')}
          onMenu={() => p.onDevicePanel('pc')}
          menuRef={p.deviceButtonRefs?.pc}
          keepFocus={keepFocus}
        />
        <SourceControl
          name="mic"
          view={view.mic}
          open={p.devicePanel === 'mic'}
          onPress={() => p.onSource('mic')}
          onMenu={() => p.onDevicePanel('mic')}
          menuRef={p.deviceButtonRefs?.mic}
          keepFocus={keepFocus}
        />
        <span className="bar-row__gap" />
        <span className="bar-answer bar-nodrag">
          <button
            type="button"
            className="hd-btn hd-btn--primary hd-btn--sm bar-btn"
            data-testid="ask-heard"
            disabled={!view.answerEnabled}
            onMouseDown={keepFocus}
            onClick={p.onAnswer}
          >
            Answer
          </button>
          <kbd className="hd-kbd" data-testid="answer-accelerator">
            {p.accelerator}
          </kbd>
        </span>
        <button
          type="button"
          ref={askButton}
          className="hd-btn hd-btn--secondary hd-btn--sm bar-btn bar-nodrag"
          data-testid="ask-open"
          aria-expanded={p.typing}
          disabled={!view.askEnabled}
          onMouseDown={keepFocus}
          onClick={p.onAskToggle}
        >
          Ask
        </button>
        <span className="bar-elapsed" data-testid="meeting-elapsed">
          {p.elapsed}
        </span>
        <button
          type="button"
          className="hd-iconbtn bar-nodrag"
          data-testid="bar-collapse"
          aria-label="Collapse the bar"
          title={p.collapseKey ? `Collapse the bar (${p.collapseKey})` : 'Collapse the bar'}
          onMouseDown={keepFocus}
          onClick={p.onCollapse}
        >
          <Icon name="collapse" size={18} />
        </button>
        <button
          type="button"
          ref={p.menuButtonRef}
          className="hd-iconbtn bar-nodrag"
          data-testid="bar-menu"
          aria-label="Meeting menu"
          aria-expanded={p.menuOpen}
          onClick={p.onMenu}
        >
          <Icon name="more" size={18} />
        </button>
        <button
          type="button"
          className="hd-btn hd-btn--secondary hd-btn--sm bar-btn bar-nodrag"
          data-testid="meeting-stop"
          onClick={p.onEnd}
        >
          End
        </button>
      </div>

      {view.pausedLine && (
        <div className="bar-paused">
          {/* PauseAnnouncer holds the same words for a screen reader. */}
          <span aria-hidden="true">{view.pausedLine}</span>
          <button
            type="button"
            className="hd-btn hd-btn--secondary hd-btn--sm bar-btn bar-nodrag"
            data-testid="go-on-listening"
            onMouseDown={keepFocus}
            onClick={(e) => {
              // This button goes with the pause. A press by keyboard (no click count) takes the focus on to one that stays.
              if (e.detail === 0) askButton.current?.focus();
              p.onGoOn();
            }}
          >
            Go on listening
          </button>
        </div>
      )}

      {p.typing && (
        <div className="bar-ask bar-nodrag">
          <label className="hd-label" htmlFor="bar-ask-input">
            Ask about this project
          </label>
          <div className="hd-ask bar-ask__field">
            <input
              id="bar-ask-input"
              ref={p.inputRef}
              data-testid="ask-input"
              value={p.question}
              maxLength={2000}
              placeholder="So… how does auth actually work?"
              onChange={(e) => p.onQuestion(e.target.value)}
              onKeyDown={(e) => {
                if (e.key === 'Enter') p.onSubmit();
                if (e.key === 'Escape') p.onCloseInput();
              }}
              onBlur={p.onCloseInput}
            />
            {/* A press must not blur the field first: the blur closes it, which would remove this button before the click lands. */}
            <button
              type="button"
              className="hd-btn hd-btn--secondary hd-btn--sm bar-btn"
              data-testid="ask-submit"
              aria-label="Send question"
              disabled={p.answering || !p.question.trim()}
              onMouseDown={keepFocus}
              onClick={p.onSubmit}
            >
              {p.answering ? STATUS_WORKING : 'Ask'}
            </button>
          </div>
        </div>
      )}

      <HeardLine
        turns={view.shown}
        expanded={p.expanded}
        expandLabel={view.expandLabel}
        onToggle={p.onToggleExpanded}
      />
    </div>
  );
}

/** The small lines under the bar: whether automatic answers are on, and a line for each source that is unavailable. */
export function BarNotes({ view }: { view: BarView }): React.JSX.Element {
  return (
    <div className="bar-notes">
      <span className="bar-note" data-testid="auto-state">
        {view.autoLine}
      </span>
      {view.notices.map((line, i) => (
        <span key={line} className="bar-note" data-testid="meeting-notice" data-notice-index={i}>
          {line}
        </span>
      ))}
    </div>
  );
}
