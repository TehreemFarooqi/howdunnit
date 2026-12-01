import React from 'react';
import type { Settings } from '../../../../shared/types';
import { prettyAccelerator } from '../../../common/accelerator';
import { SettingsGroup } from '../controls';

export function ShortcutsSection({ settings }: { settings: Settings }): React.JSX.Element {
  const hk = settings.hotkeys;
  const rows: { label: string; accelerator: string }[] = [
    { label: 'Answer now', accelerator: hk.askNow },
    { label: 'Collapse or show the bar', accelerator: hk.toggleVisibility },
  ];
  return (
    <section data-testid="settings-shortcuts">
      <h2 className="title app-settings__heading">Shortcuts</h2>
      <SettingsGroup>
        <table className="app-shortcuts body-s">
          <tbody>
            {rows.map((r) => (
              <tr key={r.label}>
                <th scope="row">{r.label}</th>
                <td>
                  <kbd className="hd-kbd">{prettyAccelerator(r.accelerator)}</kbd>
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </SettingsGroup>
    </section>
  );
}
