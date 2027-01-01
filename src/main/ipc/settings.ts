import { barSettingsView, type BarSettings } from '../../shared/bar-settings';
import { mainSettingsView } from '../../shared/main-settings';
import { INVOKE_ARGS, IPC } from '../../shared/ipc-contract';
import { barSettingsPatchSchema } from '../../shared/settings-schema';
import type { Settings } from '../../shared/types';
import { MEETING_RUNNING } from '../services/project/consent-text';
import { applySettingsPatch } from '../services/config/settings-patch';
import { settings } from '../services/config/settings';
import { handle, NOT_FROM_THIS_WINDOW, senderWindow, VALUE_REFUSED } from './handle';
import { UserFacingError } from './user-facing-error';

/**
 * Applies a settings patch for the window it came from, and fails closed: the full schema is for the main window, the bar's three
 * settings are for the bar, and any other sender is refused with nothing written. Any other key from the bar, even next to an allowed
 * one, refuses the whole patch before anything is written. The bar's reply is its own view of the settings (T31), as for settings:get.
 * While a meeting runs the main window may change only what takes effect in that meeting, the same three settings (T26): the rest
 * would apply only from the next meeting, or would move where the running meeting's data goes.
 */
export function applySettingsFrom(
  from: 'main' | 'bar' | 'test' | null,
  patch: Parameters<typeof applySettingsPatch>[0],
  inMeeting: boolean,
): Promise<Settings | BarSettings> {
  if (from === 'main') {
    if (inMeeting && !barSettingsPatchSchema.safeParse(patch).success) throw new UserFacingError(MEETING_RUNNING);
    return applySettingsPatch(patch).then(mainSettingsView);
  }
  if (from === 'bar') {
    const own = barSettingsPatchSchema.safeParse(patch);
    if (!own.success) throw new UserFacingError(NOT_FROM_THIS_WINDOW);
    return applySettingsPatch(own.data).then(barSettingsView);
  }
  throw new UserFacingError(NOT_FROM_THIS_WINDOW);
}

/** `meetingActive`: a meeting is starting or listening, or a bar exists. */
export function registerSettingsIpc(meetingActive: () => boolean): void {
  // The main window reads every setting; the bar is told only the fields it reads (T31). Anything but the main window gets the narrow view.
  handle(IPC.settingsGet, INVOKE_ARGS[IPC.settingsGet], (event) =>
    senderWindow(event) === 'main' ? mainSettingsView(settings().get()) : barSettingsView(settings().get()),
  );
  handle(
    IPC.settingsSet,
    INVOKE_ARGS[IPC.settingsSet],
    (event, patch) => applySettingsFrom(senderWindow(event), patch, meetingActive()),
    VALUE_REFUSED,
  );
}
