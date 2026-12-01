import React, { useRef } from 'react';
import type { SourceName } from '../../../shared/audio';
import type { MicrophoneListState } from '../../common/devices';
import { useDismiss } from '../../common/useDismiss';

/** The sentence the PC audio menu says, exactly: there is no choice to make there. */
export const PC_AUDIO_SENTENCE =
  "Howdunnit hears what Windows plays on its default output. Change it in Windows' sound settings.";

/** What the microphone menu says when it has no list to show. Nothing is said while the list loads. */
export const MIC_LIST_SENTENCES = {
  'no-names': 'Windows gives no microphone names while the microphone is off.',
  failed: 'The microphone list could not be read.',
  empty: 'The microphone list is empty.',
} as const;

export interface DeviceMenuProps {
  kind: SourceName;
  /** The microphones Windows lists (with names), for the microphone menu. */
  choices: Array<{ id: string; label: string }>;
  /** What the list is: not read yet, read, not readable, without names or really empty. */
  listState: MicrophoneListState;
  /** A press or a choice on the microphone is being worked out: no choice can be made meanwhile. */
  busy: boolean;
  /** The id of the microphone that is open, for its ticked line. */
  currentId: string | null;
  /** The name of the output device Windows plays on, or null when Windows gave no names. */
  outputName: string | null;
  onChoose: (id: string) => void;
  onClose: () => void;
  /** The button that opened the menu: a press on it is not a press outside. */
  anchorRef?: React.RefObject<HTMLElement | null>;
}

/**
 * A small panel under the bar, in the same place and with the same room as the meeting menu (the page makes the window tall enough while it
 * is open). The microphone's lists the inputs and reopens the microphone with the one chosen; the PC audio's only says what is heard. It
 * closes on a press outside it and on Escape.
 */
export function DeviceMenu(p: DeviceMenuProps): React.JSX.Element {
  const panel = useRef<HTMLDivElement>(null);
  useDismiss(p.onClose, { inside: [panel, p.anchorRef], escape: true });
  return (
    <div className="bar-menu bar-menu--left bar-nodrag" data-testid="bar-device-panel" data-kind={p.kind} ref={panel}>
      {p.kind === 'pc' ? (
        <>
          <p className="bar-menu__text" data-testid="pc-audio-sentence">
            {PC_AUDIO_SENTENCE}
          </p>
          {p.outputName && (
            <p className="bar-menu__text" data-testid="pc-output-name">
              {p.outputName}
            </p>
          )}
        </>
      ) : p.listState === 'loading' ? null : p.listState !== 'choices' ? (
        <p className="bar-menu__text" data-testid="mic-choices-empty" data-list-state={p.listState}>
          {MIC_LIST_SENTENCES[p.listState]}
        </p>
      ) : (
        <ul className="bar-menu__list" data-testid="mic-choices">
          {p.choices.map((c) => (
            <li key={c.id}>
              <button
                type="button"
                className={`bar-menu__choice${c.id === p.currentId ? ' is-current' : ''}`}
                data-testid="mic-choice"
                aria-pressed={c.id === p.currentId}
                title={c.label}
                disabled={p.busy}
                onClick={() => p.onChoose(c.id)}
              >
                {c.label}
              </button>
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}
