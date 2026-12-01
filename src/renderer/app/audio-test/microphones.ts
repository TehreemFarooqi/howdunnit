import { useEffect, useState } from 'react';
import { microphoneMenu, type DeviceInfo, type SavedMicrophone } from '../../common/devices';

// The list of microphones the main window shows, always and not only during a check. The page asks the browser for the devices' names only:
// the page is never given a microphone (main answers yes to the check for audio media in this window so that the names are shown, and
// refuses every request; threat model T30). It reads the list at once and again when Windows says a device came or went.

export interface MicrophoneSource {
  enumerateDevices(): Promise<DeviceInfo[]>;
  addEventListener(type: 'devicechange', listener: () => void): void;
  removeEventListener(type: 'devicechange', listener: () => void): void;
}

/** Calls `onList` with the microphones now and after every device change. Returns the function that stops watching. */
export function watchMicrophones(source: MicrophoneSource, onList: (list: SavedMicrophone[]) => void): () => void {
  let alive = true;
  let newest = 0;
  const read = (): void => {
    const mine = ++newest;
    source.enumerateDevices().then(
      (devices) => {
        // An older read that finishes after a newer one is dropped.
        if (alive && mine === newest) onList(microphoneMenu(devices));
      },
      () => undefined, // the list stays as it was
    );
  };
  source.addEventListener('devicechange', read);
  read();
  return () => {
    alive = false;
    source.removeEventListener('devicechange', read);
  };
}

/** The microphones Windows has, kept up to date while the screen is open. Empty until the first read. */
export function useMicrophones(): SavedMicrophone[] {
  const [list, setList] = useState<SavedMicrophone[]>([]);
  useEffect(() => watchMicrophones(navigator.mediaDevices as unknown as MicrophoneSource, setList), []);
  return list;
}
