import { useCallback, useEffect, useRef, useState } from 'react';
import type { AccountStatus } from '../../../shared/types';
import { typedLineOf, typedReader } from './typed-left';

/**
 * The typed-questions line of the Ask view. While `live` (on screen, with an account that can be used) the account is read when it
 * becomes so, each time main says it changed, and when `ended` is told of an answer. Nothing waits for a read.
 */
export function useTypedLine(live: boolean): { line: string | null; ended: (done: boolean) => void } {
  const [status, setStatus] = useState<AccountStatus | null>(null);
  const reader = useRef<ReturnType<typeof typedReader> | null>(null);
  useEffect(() => {
    if (!live) return;
    const mine = typedReader(() => window.howdunnit.accountStatus(), setStatus);
    reader.current = mine;
    mine.read();
    const off = window.howdunnit.onAccountChanged(mine.read);
    return () => {
      off();
      mine.stop();
      reader.current = null;
    };
  }, [live]);
  const ended = useCallback((done: boolean): void => reader.current?.ended(done), []);
  return { line: live ? typedLineOf(status) : null, ended };
}
