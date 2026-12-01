import { useEffect, useState } from 'react';
import type { DeviceInfo } from '../../common/devices';
import type { BarPanel } from '../bar-view';

/** The list Windows gave when a device menu opened: not read yet, read, or not readable. */
export function useDeviceList(panel: BarPanel): { devices: DeviceInfo[]; loaded: boolean; failed: boolean } {
  const [deviceList, setDeviceList] = useState<{ devices: DeviceInfo[] | null; failed: boolean }>({
    devices: null,
    failed: false,
  });
  // The device lists are read when a device menu opens (Windows gives names once the page holds the microphone), and not kept.
  useEffect(() => {
    if (panel !== 'mic' && panel !== 'pc') return;
    let current = true;
    setDeviceList({ devices: null, failed: false });
    navigator.mediaDevices
      .enumerateDevices()
      .then((list) => current && setDeviceList({ devices: list, failed: false }))
      .catch(() => current && setDeviceList({ devices: null, failed: true }));
    return () => {
      current = false;
    };
  }, [panel]);
  return { devices: deviceList.devices ?? [], loaded: deviceList.devices !== null, failed: deviceList.failed };
}
