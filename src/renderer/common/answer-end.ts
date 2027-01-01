import type { AskState } from './ask-state';

/** Says once when an answer stops being written: it ends, or its box goes while it is still being written. */
export function answerEnd(): {
  status(status: AskState['status'], onEnd?: (done: boolean) => void): void;
  gone(onEnd?: (done: boolean) => void): void;
} {
  let writing = false;
  return {
    status(status, onEnd) {
      const ended = writing && status !== 'working';
      writing = status === 'working';
      if (ended) onEnd?.(status === 'done');
    },
    gone(onEnd) {
      if (writing) onEnd?.(false);
      writing = false;
    },
  };
}
