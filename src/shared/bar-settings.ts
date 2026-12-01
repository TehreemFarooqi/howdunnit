import type { Settings } from './types';

/**
 * The settings the meeting bar's page is told: exactly the fields it reads, and nothing else. The bar can send text to the answer
 * providers (a typed question) and audio to the speech service, so it is never given what it does not need: no project folder, no
 * provider and no address (threat model T31). The bar's store is typed with this, so a field the bar starts reading has to be added
 * here first.
 */
export interface BarSettings {
  /** The project a question typed on the bar is asked about (an id, never a folder). */
  activeProjectId: Settings['activeProjectId'];
  /** The bar's background opacity and text size, which the bar also writes. */
  overlay: Pick<Settings['overlay'], 'opacity' | 'fontSize'>;
  /** Shown on the bar as the keys for Answer and for collapsing. */
  hotkeys: Pick<Settings['hotkeys'], 'toggleVisibility' | 'askNow'>;
  /** The automatic-answer switch on the bar's menu, and the microphone the bar opens at the start. */
  meeting: Pick<Settings['meeting'], 'autoAnswer' | 'micDevice'>;
}

/** Copies the bar's fields one by one, so a field added to a settings group later does not reach the bar unless it is named here. */
export function barSettingsView(s: Settings): BarSettings {
  const mic = s.meeting.micDevice;
  return {
    activeProjectId: s.activeProjectId,
    overlay: { opacity: s.overlay.opacity, fontSize: s.overlay.fontSize },
    hotkeys: { toggleVisibility: s.hotkeys.toggleVisibility, askNow: s.hotkeys.askNow },
    meeting: { autoAnswer: s.meeting.autoAnswer, micDevice: mic === null ? null : { id: mic.id, label: mic.label } },
  };
}
