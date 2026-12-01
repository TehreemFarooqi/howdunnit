import { useEffect, useMemo, useState } from 'react';
import type { DeepPartial, Settings } from '../../shared/types';
import { deepMerge } from '../../shared/merge';
import { cleanIpcError } from '../common/format';
import { createSettingsSaver } from '../common/settings-save';

export interface SettingsHandle {
  settings: Settings | null;
  loadError: string | null;
  saveError: string | null;
  /** Applies the patch to local state immediately (optimistic) and persists it. */
  update: (patch: DeepPartial<Settings>) => Promise<void>;
}

/** The shape every settings section, the setup screen and the provider form receive from the hook. */
export interface SettingsProps {
  settings: Settings;
  /** Applies the patch to local state immediately (optimistic) and persists it. */
  update: (patch: DeepPartial<Settings>) => Promise<void>;
}

/** Hands settings changed elsewhere to `set`; the returned function stops listening. */
export function watchSettings(
  api: { onSettingsChanged: (cb: (s: Settings) => void) => () => void },
  set: (s: Settings) => void,
): () => void {
  return api.onSettingsChanged(set);
}

/** The sentence shown when the settings could not be loaded. */
export const settingsLoadMessage = (err: unknown): string => cleanIpcError(err);

/** The settings held by the main window: loaded once, kept in step with changes made elsewhere. */
export function useSettings(): SettingsHandle {
  const [settings, setSettings] = useState<Settings | null>(null);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [saveError, setSaveError] = useState<string | null>(null);

  useEffect(() => {
    window.howdunnit
      .settingsGet()
      .then(setSettings)
      .catch((err) => setLoadError(settingsLoadMessage(err)));
    // Sync changes made elsewhere (overlay toggles, hotkeys, other windows).
    return watchSettings(window.howdunnit, setSettings);
  }, []);

  // Resolves once main has handled the patch (saved or rejected), so callers can refresh what depends on it.
  const saver = useMemo(
    () =>
      createSettingsSaver<DeepPartial<Settings>>({
        // Optimistic: the UI must never wait on the IPC round trip.
        apply: (patch) => setSettings((prev) => (prev ? deepMerge(prev, patch) : prev)),
        send: (patch) => window.howdunnit.settingsSet(patch),
        readBack: () => window.howdunnit.settingsGet().then(setSettings),
        setError: setSaveError,
      }),
    [],
  );
  const update = saver.save;

  return { settings, loadError, saveError, update };
}
