import { useEffect, useRef } from 'react';
import { onAnswerKey, onDetectedQuestion } from '../controller';

/**
 * The Answer shortcut answers what was heard (main says if there is nothing yet). A question the meeting service detected arrives
 * without its text: the page asks for it through the call the Answer button uses.
 */
export function useAnswerKeys(o: {
  listening: boolean;
  projectId: string | null;
  askHeard(projectId: string | null): void;
  askAuto(projectId: string | null, allowed?: () => boolean): void;
}): void {
  const live = useRef({ listening: o.listening, projectId: o.projectId });
  live.current = { listening: o.listening, projectId: o.projectId };
  const { askHeard, askAuto } = o;
  useEffect(() => onAnswerKey(() => askHeard(live.current.projectId)), [askHeard]);
  useEffect(
    () =>
      onDetectedQuestion(() => {
        if (live.current.listening && live.current.projectId)
          askAuto(live.current.projectId, () => live.current.listening);
      }),
    [askAuto],
  );
}
