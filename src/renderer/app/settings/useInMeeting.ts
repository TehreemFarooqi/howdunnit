import { useEffect, useState } from 'react';
import { isMeetingRunning } from '../../../shared/meeting-state';
import { pollWhileVisible } from '../../common/poll';

/**
 * Whether a meeting is starting or listening, for the Settings view. Meeting state events go to the meeting bar only, so this window asks
 * now and then while `active` (the Settings view is open) and the window is shown; a meeting is minutes long.
 */
export function useInMeeting(active: boolean): boolean {
  const [inMeeting, setInMeeting] = useState(false);
  useEffect(() => {
    if (!active) return;
    let alive = true;
    const stop = pollWhileVisible(() => {
      void window.howdunnit.meetingStatus().then(
        (s) => alive && setInMeeting(isMeetingRunning(s.state)),
        () => undefined,
      );
    }, 1500);
    return () => {
      alive = false;
      stop();
    };
  }, [active]);
  return inMeeting;
}
