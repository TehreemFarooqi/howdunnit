import { IPC, INVOKE_ARGS } from '../../shared/ipc-contract';
import { getMainWindow, mainWindowId } from '../windows/main-window';
import { barExists } from '../windows/overlay-id';
import { isMeetingRunning } from '../../shared/meeting-state';
import { configureAudioTest, type AudioTestDeps } from '../windows/audio-test';
import { destroyAudioTestWindow, openAudioTestWindow } from '../windows/audio-test-window';
import { handle } from './handle';
import { getMeeting } from '../services/registry';

const realDeps = (): AudioTestDeps => ({
  mainId: mainWindowId,
  // A bar that exists belongs to a meeting that is starting, running or just ending: the test waits for all of them.
  meetingBusy: () => isMeetingRunning(getMeeting().status().state) || barExists(),
  now: () => Date.now(),
  open: openAudioTestWindow,
  destroy: destroyAudioTestWindow,
  notify: (status) => {
    try {
      const win = getMainWindow();
      if (win) win.webContents.send(IPC.evAudioTestStatus, status);
    } catch {
      // the window is going away: nothing is left to tell
    }
  },
});

/**
 * The audio test's two channels. `meeting:audio-test` is for the main window only: it starts or ends a test, which is a hidden window of
 * ours that does the listening. `meeting:audio-test-report` is for that hidden window only: levels and errors, never audio.
 */
export function registerAudioTestIpc(deps: AudioTestDeps = realDeps()): void {
  const gate = configureAudioTest(deps);
  handle(IPC.audioTest, INVOKE_ARGS[IPC.audioTest], (event, { on, microphone, micDeviceId }) => {
    if (!on) {
      gate.stop();
      return undefined;
    }
    return gate.start(event.sender.id, { microphone, micDeviceId: microphone ? (micDeviceId ?? null) : null });
  });
  handle(IPC.audioTestReport, INVOKE_ARGS[IPC.audioTestReport], (event, report) => {
    gate.report(event.sender.id, report);
  });
}
