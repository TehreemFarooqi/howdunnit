// The overlay is a view over the meeting state main owns. It starts and stops capture when main says so and sends
// the audio frames; it never decides whether a meeting is on.
//
// The reply of meetingStart() and the state events main sends during a start reach this page in either order, so
// nothing here depends on the order. The capture runs for a meeting exactly when main's state says that meeting is
// listening and the reply of that same meeting's start has told this page what to capture.

import type { SourceName } from '../../shared/audio';
import type { BarSettings } from '../../shared/bar-settings';
import { deepMerge } from '../../shared/merge';
import type { BarSettingsPatch } from '../../shared/settings-schema';
import type { CaptureSource, DeepPartial, MeetingStatus } from '../../shared/types';
import { createSettingsSaver } from '../common/settings-save';
import type { AskFieldApi } from './ask-field';
import { beginCapture, endCapture, startSource, stopSource } from './audio/meeting-capture';
import { sourceState } from './status';
import { useOverlayStore } from './store';

/** What the reply of the start said, for the meeting it named. Null before a reply, and after End. */
let started: { meetingId: number; source: CaptureSource; microphone: boolean } | null = null;
/** The meeting whose capture is running or still starting, or null. */
let capturing: number | null = null;
/** Bumped whenever a capture is begun or ended, so a capture that was still starting can tell it has been replaced. */
let captureGen = 0;
/** The capture that is still starting, so a start can wait for it. */
let pending: Promise<void> | null = null;

/** The microphone the user chose in the bar's menu for this meeting, or null: the saved or default one. Not saved anywhere. */
let chosenMic: string | null = null;
/** A press of a control is being worked out: another press of the same control waits for it (it is ignored). */
const busy: Record<SourceName, boolean> = { pc: false, mic: false };
/** The user pressed this source off and nothing has switched it on since: a failure to open it that arrives now is stale. */
const pressedOff: Record<SourceName, boolean> = { pc: false, mic: false };

/** Marks a press or choice on a source as being worked out (kept here for the guard and in the store for the menu). */
function setBusy(name: SourceName, on: boolean): void {
  busy[name] = on;
  useOverlayStore.getState().setBusy(name, on);
}

const ignore = (): undefined => undefined;

/** The capture is wanted when main says this meeting is listening and the reply for this same meeting has arrived. */
export function captureWanted(meeting: MeetingStatus, reply: { meetingId: number } | null): boolean {
  return (
    meeting.state === 'listening' &&
    reply !== null &&
    meeting.meetingId !== undefined &&
    meeting.meetingId === reply.meetingId
  );
}

/** Brings the capture in line with the state and the reply. Called after every state event, the reply and every capture that settles. */
function reconcile(): void {
  const meeting = useOverlayStore.getState().meeting;
  if (started && captureWanted(meeting, started)) {
    if (capturing !== started.meetingId) pending = capture(started);
    return;
  }
  // A meeting that is still starting under the id of the reply is the one this page started: it ends nothing.
  const mine = started !== null && meeting.state === 'starting' && meeting.meetingId === started.meetingId;
  if (capturing !== null && !mine) {
    captureGen++;
    capturing = null;
    endCapture();
  }
}

/**
 * If the PC's audio cannot start, main is told once. The meeting goes on without it (main marks the PC audio unavailable and closes
 * its speech stream; the microphone and typed questions keep working) and the bar stays; this page does not try again by itself.
 */
async function capture(reply: { meetingId: number; source: CaptureSource; microphone: boolean }): Promise<void> {
  const mine = ++captureGen;
  capturing = reply.meetingId;
  pressedOff.pc = false;
  pressedOff.mic = false;
  try {
    await beginCapture(reply.source, {
      microphone: reply.microphone,
      micDevice: useOverlayStore.getState().settings?.meeting?.micDevice ?? null,
      // The page could not open the microphone: main is told to switch it off (it closes that stream), and the control shows it as unavailable.
      onMicFailed: () => {
        if (mine !== captureGen || pressedOff.mic) return;
        useOverlayStore.getState().setFailed('mic', true);
        void window.howdunnit.meetingSetSource('mic', false).catch(ignore);
      },
      // The system-audio track ended. Same notice as a capture the OS refused; the meeting stays up.
      onPcUnavailable: () => {
        if (mine !== captureGen || pressedOff.pc) return;
        useOverlayStore.getState().setFailed('pc', true);
        void window.howdunnit.meetingCaptureFailed().catch(ignore);
      },
    });
  } catch {
    // Replaced or ended meanwhile: whatever did that owns the meeting now, this failure is stale.
    if (mine !== captureGen) return;
    // The user pressed PC audio off while it was still opening: it stays off, and there is nothing to report.
    if (pressedOff.pc) return;
    // `capturing` keeps this meeting's number, so no state event starts the capture again, and whatever did open (the microphone) stays open.
    useOverlayStore.getState().setFailed('pc', true);
    await window.howdunnit.meetingCaptureFailed().catch(ignore);
    return;
  }
  if (mine === captureGen) reconcile(); // the meeting may have ended while the capture was starting
}

export async function initController(): Promise<void> {
  const api = window.howdunnit;
  const store = useOverlayStore;
  store.getState().setSettings(await api.settingsGet());
  api.onSettingsChanged((next) => store.getState().setSettings(next));
  api.onMeetingState((m) => {
    const { paused, micUnavailable } = store.getState().meeting;
    store.getState().setMeeting(m);
    // Only when the pause begins: while going on, a state that still says paused must not stop what was just opened. Both are
    // stopped, whatever the pause names: a source whose stream failed still holds its capture.
    if (!paused && m.paused) {
      closeCapture('pc');
      closeCapture('mic');
    } else if (micUnavailable !== true && m.micUnavailable === true) {
      // Main gave the microphone's stream up: the microphone is let go. A press opens it again.
      closeCapture('mic');
    }
    if (m.state === 'idle') {
      store.getState().setTurns([]);
      store.getState().clearHeardQuestions();
      store.getState().resetNotices();
    }
    reconcile();
  });
  api.onAutoPaused(() => store.getState().setAutoPaused(true));
  // Main sends the question it took for a heard ask, before the answer starts, and also for an ask a later one supersedes. It can
  // reach this page before or after the answer's own events, so it is only kept here, by request id, for the card to look up.
  api.onAnswerQuestion((e) => store.getState().addHeardQuestion(e.requestId, e.question));
  api.onMeetingTranscript((t) => {
    store.getState().setTurns(t.turns);
    // Main repeats its notice codes with every turn while they hold and sends none when they end: the lines follow the codes, and only a change is news.
    store.getState().setMainNotices(t.noticeCodes ?? (t.noticeCode ? [t.noticeCode] : []));
  });
  // A meeting already listening here has no start reply held by this page, so it starts no capture (a reload ends the meeting in main).
  store.getState().setMeeting(await api.meetingStatus());
}

/**
 * Asks main to start the meeting this bar was made for. A rejected start is not shown and not retried: main has already
 * closed the bar and the main window says why.
 */
export async function startMeeting(): Promise<void> {
  chosenMic = null;
  pressedOff.pc = false;
  pressedOff.mic = false;
  try {
    started = await window.howdunnit.meetingStart();
  } catch {
    return;
  }
  reconcile();
  await pending;
}

let opened = false;

/** What the page does on load: register every listener, then start the meeting, once. Never again for this bar. */
export async function openBar(): Promise<void> {
  if (opened) return;
  opened = true;
  await initController();
  await startMeeting();
}

export async function stopMeeting(): Promise<void> {
  started = null;
  capturing = null;
  captureGen++;
  chosenMic = null;
  try {
    endCapture();
  } finally {
    // End must reach main even if tearing the audio down throws.
    useOverlayStore.getState().resetNotices();
    await window.howdunnit.meetingStop().catch(() => undefined);
  }
}

/** Whether the meeting that was running when a press began is still the listening one. */
function stillListening(meetingId: number): boolean {
  const m = useOverlayStore.getState().meeting;
  return started !== null && started.meetingId === meetingId && m.state === 'listening' && m.meetingId === meetingId;
}

/**
 * Switches a source on. The capture is opened first, and main is told the source is on only when it is running: otherwise the status
 * would say "on" with no audio. A capture that cannot be opened leaves the control unavailable and tells main the source is not heard
 * (the PC audio: capture failed; the microphone: switched off, so main closes its stream).
 */
async function switchOn(name: SourceName, deviceId?: string): Promise<void> {
  if (started === null) return;
  const { meetingId, source } = started;
  const store = useOverlayStore.getState();
  const wanted = name === 'mic' ? (deviceId ?? chosenMic ?? undefined) : undefined;
  pressedOff[name] = false;
  let running: boolean;
  try {
    running = await startSource(name, {
      source,
      deviceId: wanted,
      micDevice: store.settings?.meeting?.micDevice ?? null,
      onPcUnavailable:
        name === 'pc'
          ? () => {
              if (!stillListening(meetingId) || pressedOff.pc) return;
              useOverlayStore.getState().setFailed('pc', true);
              void window.howdunnit.meetingCaptureFailed().catch(ignore);
            }
          : undefined,
      onMicFailed:
        name === 'mic'
          ? () => {
              if (!stillListening(meetingId) || pressedOff.mic) return;
              useOverlayStore.getState().setFailed('mic', true);
              void window.howdunnit.meetingSetSource('mic', false).catch(ignore);
            }
          : undefined,
    });
  } catch {
    // The chosen device could not be opened (unplugged, say): the choice is forgotten, so the next try is the saved or default microphone.
    if (name === 'mic') {
      if (wanted !== undefined) chosenMic = null;
      useOverlayStore.getState().setMicDeviceId(null); // the old capture was stopped before this one began
    }
    if (!stillListening(meetingId)) return;
    useOverlayStore.getState().setFailed(name, true);
    if (name === 'pc') await window.howdunnit.meetingCaptureFailed().catch(ignore);
    else await window.howdunnit.meetingSetSource('mic', false).catch(ignore);
    return;
  }
  if (!running) return; // replaced meanwhile: whatever replaced it owns the source now
  if (!stillListening(meetingId)) {
    try {
      stopSource(name); // the meeting ended while this was opening
    } catch {
      // nothing more to stop
    }
    return;
  }
  useOverlayStore.getState().setFailed(name, false);
  await window.howdunnit.meetingSetSource(name, true).catch(ignore);
}

/** Stops a source's capture on this page: its tracks are stopped, so Windows' own indicator goes off for the microphone. */
function closeCapture(name: SourceName): void {
  try {
    stopSource(name);
  } catch {
    // the rest of it is stopped anyway
  }
  pressedOff[name] = true;
  if (name === 'pc') useOverlayStore.getState().setLevel(0);
  if (name === 'mic') useOverlayStore.getState().setMicDeviceId(null);
}

/** Switches a source off: its capture is stopped and main is told. */
async function switchOff(name: SourceName): Promise<void> {
  closeCapture(name);
  await window.howdunnit.meetingSetSource(name, false).catch(ignore);
}

/** A press on a source's control: on becomes off, and off or unavailable tries the capture again and switches on only if it runs. */
export async function pressSource(name: SourceName): Promise<void> {
  const { meeting, failed } = useOverlayStore.getState();
  const state = sourceState(meeting, failed, name);
  if (busy[name] || started === null || (state !== 'on' && state !== 'off' && state !== 'unavailable')) return;
  setBusy(name, true);
  try {
    await (state === 'on' ? switchOff(name) : switchOn(name));
  } finally {
    setBusy(name, false);
  }
}

/** "Go on listening": the sources the pause switched off are switched on again, as a press on each does. */
export async function goOnListening(): Promise<void> {
  await Promise.all((useOverlayStore.getState().meeting.paused?.sources ?? []).map(pressSource));
}

/** A microphone chosen in the bar's menu: the microphone is reopened with it, for this meeting only (nothing is saved). */
export async function chooseMicrophone(deviceId: string): Promise<void> {
  const { meeting, failed } = useOverlayStore.getState();
  const state = sourceState(meeting, failed, 'mic');
  if (busy.mic || started === null || state === 'starting') return;
  setBusy('mic', true);
  try {
    chosenMic = deviceId;
    await switchOn('mic', deviceId);
  } finally {
    setBusy('mic', false);
  }
}

// What the bar's own page, hooks and components ask of main, so each call, what happens to a refusal and the order of the
// subscriptions are read here. The shared answer code (common/useAsk.ts, common/AnswerView.tsx) and the audio frames call main directly.

/** Tells main how tall the content is. A refusal is dropped: the next change sends again. */
export function reportHeight(height: number): void {
  void window.howdunnit.overlayResize(height).catch(ignore);
}

/** Tells main which shape the page draws. The reply goes back to the caller, who undoes its change on a refusal. */
export function reportCollapsed(collapsed: boolean): Promise<void> {
  return window.howdunnit.overlayCollapse(collapsed);
}

/** Brings the main window forward. A refusal is dropped. */
export function openMainWindow(): void {
  void window.howdunnit.showMain().catch(ignore);
}

/**
 * Writes one of the three settings the bar may change, the way the main window does: shown at once, and on a refusal main's sentence
 * is shown and the menu goes back to what main holds (a range left at the refused value moves back). Nothing is retried. Only the
 * latest write may show a sentence or read back.
 */
const barSaver = createSettingsSaver<BarSettingsPatch>({
  apply: (patch) => {
    const store = useOverlayStore.getState();
    if (store.settings) store.setSettings(deepMerge(store.settings, patch as DeepPartial<BarSettings>));
  },
  send: (patch) => window.howdunnit.settingsSet(patch),
  readBack: async () => {
    const held = await window.howdunnit.settingsGet();
    useOverlayStore.getState().setSettings(held);
  },
  setError: (message) => useOverlayStore.getState().setSaveError(message),
});

export const setBarSetting = barSaver.save;
/** The menu that shows a refusal has closed: a refusal that arrives later leaves no line for the next time it opens. */
export const hushBarSettingErrors = barSaver.hush;

/** The collapse shortcut; the return value stops listening. */
export const onCollapseKey = (cb: () => void): (() => void) => window.howdunnit.onToggleCollapse(cb);
/** The Answer shortcut. */
export const onAnswerKey = (cb: () => void): (() => void) => window.howdunnit.onForceAnswer(cb);
/** A question the meeting service detected. */
export const onDetectedQuestion = (cb: () => void): (() => void) => window.howdunnit.onAutoAnswer(cb);

/** The one call the typed field makes: main makes the window focusable while the field is open. */
export const askFieldApi: AskFieldApi = { overlayAskInput: (open) => window.howdunnit.overlayAskInput(open) };
