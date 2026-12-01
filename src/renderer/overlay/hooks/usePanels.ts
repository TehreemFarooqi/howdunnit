import { useEffect, useReducer } from 'react';
import type { SourceName } from '../../../shared/audio';
import { panelReducer, type BarPanel, type BarView } from '../bar-view';

/** The panel under the bar: the meeting menu, a device menu, or none. Only one is open at a time (bar-view.ts holds the rules). */
export function usePanels(
  view: Pick<BarView, 'mic' | 'pc'>,
  collapsed: boolean,
): { panel: BarPanel; toggle(panel: 'meeting' | SourceName): void; close(only?: 'meeting' | SourceName): void } {
  const [panel, dispatch] = useReducer(panelReducer, null);
  // A device menu belongs to a control that can be used: it goes when the meeting stops listening or the control is locked.
  useEffect(() => {
    dispatch({ type: 'lock', mic: view.mic.menuDisabled, pc: view.pc.menuDisabled });
  }, [panel, view.mic.menuDisabled, view.pc.menuDisabled]);
  // Collapsing takes the menu away with the bar that held it.
  useEffect(() => {
    if (collapsed) dispatch({ type: 'shape', collapsed });
  }, [collapsed]);
  return {
    panel,
    toggle: (name) => dispatch({ type: 'toggle', panel: name }),
    close: (only) => dispatch({ type: 'close', only }),
  };
}
