import React, { useId } from 'react';
import type { ThemeSetting } from '../../../../shared/types';
import type { SettingsProps } from '../../useSettings';
import { SettingsGroup } from '../controls';

const THEMES: { id: ThemeSetting; label: string }[] = [
  { id: 'dark', label: 'Graphite' },
  { id: 'light', label: 'Lab white' },
  { id: 'system', label: 'Follow Windows' },
];

export function chooseTheme(update: SettingsProps['update'], theme: ThemeSetting): void {
  void update({ appearance: { theme } });
}

export function AppearanceSection({ settings, update }: SettingsProps): React.JSX.Element {
  const labelId = useId();
  return (
    <section data-testid="settings-appearance">
      <h2 className="title app-settings__heading">Appearance</h2>
      <SettingsGroup>
        <span id={labelId} className="hd-label">
          Theme
        </span>
        <div role="group" aria-labelledby={labelId} className="app-theme">
          {THEMES.map((t) => (
            <button
              key={t.id}
              type="button"
              aria-pressed={settings.appearance.theme === t.id}
              className="hd-btn hd-btn--secondary hd-btn--sm app-theme__choice"
              data-testid={`theme-${t.id}`}
              onClick={() => chooseTheme(update, t.id)}
            >
              {t.label}
            </button>
          ))}
        </div>
        <p className="app-setting__help body-s hd-muted">The meeting bar is always dark.</p>
      </SettingsGroup>
    </section>
  );
}
