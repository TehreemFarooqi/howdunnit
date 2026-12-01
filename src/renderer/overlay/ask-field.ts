// The typed question field of the bar and the window's focus. Main makes the bar window focusable while the field is open
// (`overlayAskInput(true)`) and passive again when it is closed. The rule kept here: the page asks for focus only when it
// really opens a field, and gives it back whenever the field goes away for any reason, so the window is never left
// focusable with nothing in it. Kept apart from the component so each path can be tested.

import { keepTyping } from '../common/ask-input';

export interface AskFieldApi {
  overlayAskInput(open: boolean): Promise<unknown>;
}

export interface AskField {
  /** Opens the field if the meeting is listening and it is not open: asks main for focus, shows the field once main has said yes. */
  open(): void;
  /** Closes the field and gives the focus back, once. Send, Escape, blur and any drop by the page all come here. A closed field does nothing. */
  close(): void;
  /** The field is shown (not merely asked for). */
  isOpen(): boolean;
}

/**
 * `show` is told when the field appears and when it goes. `listening` says whether the meeting is listening now: an open
 * request that main answers after that changed was made under the other state, so its field is dropped and the focus given back.
 */
export function createAskField(api: AskFieldApi, show: (open: boolean) => void, listening: () => boolean): AskField {
  let phase: 'closed' | 'opening' | 'open' = 'closed';
  let generation = 0;
  const release = (): void => void api.overlayAskInput(false).catch(() => undefined);

  return {
    open() {
      if (phase !== 'closed' || !listening()) return;
      phase = 'opening';
      const mine = ++generation;
      api.overlayAskInput(true).then(
        () => {
          if (mine !== generation) return; // closed meanwhile: that already gave the focus back
          if (!keepTyping(true, listening())) {
            phase = 'closed';
            release();
            return;
          }
          phase = 'open';
          show(true);
        },
        () => {
          if (mine === generation) phase = 'closed';
        },
      );
    },
    close() {
      if (phase === 'closed') return;
      const wasShown = phase === 'open';
      phase = 'closed';
      generation++;
      release();
      if (wasShown) show(false);
    },
    isOpen: () => phase === 'open',
  };
}

/** What Enter does in the field: send the question, keep the field open with its text (an answer is being written, or there is no project), or close an empty field. */
export function submitAction(s: {
  question: string;
  projectId: string | null;
  answering: boolean;
}): 'send' | 'keep' | 'close' {
  if (!s.question.trim()) return 'close';
  return s.projectId && !s.answering ? 'send' : 'keep';
}
