// The audio devices Windows lists, as plain values, so the rules for choosing among them can be tested without a browser.

/** What `enumerateDevices()` gives for one device (a `MediaDeviceInfo` has these three). Labels are empty until the page has media permission. */
export interface DeviceInfo {
  deviceId: string;
  kind: string;
  label: string;
}

/** The microphone saved in the settings: its id and the name it had, because an id can change between runs. */
export interface SavedMicrophone {
  id: string;
  label: string;
}

const inputs = (devices: readonly DeviceInfo[]): DeviceInfo[] =>
  devices.filter((d) => d.kind === 'audioinput' && d.deviceId !== '');

/**
 * The saved microphone among the devices now listed: the one with the same id first, then the one with the same name, else null (the
 * default device is used). Only audio inputs are looked at, and an empty name matches nothing.
 */
export function matchMicrophone(devices: readonly DeviceInfo[], saved: SavedMicrophone | null): DeviceInfo | null {
  if (!saved) return null;
  const list = inputs(devices);
  const byId = list.find((d) => d.deviceId === saved.id);
  if (byId) return byId;
  if (saved.label === '') return null;
  return list.find((d) => d.label !== '' && d.label === saved.label) ?? null;
}

/** The microphones the menu offers: each once, with a name, without the "communications" copy Windows adds of the default one. */
export function microphoneChoices(devices: readonly DeviceInfo[]): SavedMicrophone[] {
  const seen = new Set<string>();
  const out: SavedMicrophone[] = [];
  for (const d of inputs(devices)) {
    if (d.deviceId === 'communications' || d.label === '' || seen.has(d.deviceId)) continue;
    seen.add(d.deviceId);
    out.push({ id: d.deviceId, label: d.label });
  }
  return out;
}

/**
 * The microphones the before-you-start screen and Settings list: every named microphone Windows has, once, without the "default" and
 * "communications" copies Windows adds (the menu's own first entry is Windows' default).
 */
export function microphoneMenu(devices: readonly DeviceInfo[]): SavedMicrophone[] {
  return microphoneChoices(devices).filter((d) => d.id !== 'default');
}

/** What the microphone menu has to say about its list. Decided from these flags, never from a sentence. */
export type MicrophoneListState = 'loading' | 'choices' | 'failed' | 'no-names' | 'empty';

/**
 * Loading until enumerateDevices has answered. Failed when it rejected. Choices when a named microphone is listed. Otherwise no names are
 * to be had while the page holds no microphone (Windows gives names only to a page that holds one), and a list that is empty although the
 * page holds one is really empty.
 */
export function microphoneListState(p: {
  loaded: boolean;
  failed: boolean;
  devices: readonly DeviceInfo[];
  holdsMicrophone: boolean;
}): MicrophoneListState {
  if (p.failed) return 'failed';
  if (!p.loaded) return 'loading';
  if (microphoneChoices(p.devices).length > 0) return 'choices';
  return p.holdsMicrophone ? 'empty' : 'no-names';
}

/** The name of the output device Windows plays on (the `default` output), or null when Windows gave no name. */
export function outputName(devices: readonly DeviceInfo[]): string | null {
  const d = devices.find((x) => x.kind === 'audiooutput' && x.deviceId === 'default');
  return d && d.label !== '' ? d.label : null;
}
