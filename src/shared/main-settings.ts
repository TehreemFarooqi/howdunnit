import type { Settings } from './types';

/** The settings the main window is told: a project's number with the account is the main process's own. */
export const mainSettingsView = (s: Settings): Settings => ({
  ...s,
  projects: s.projects.map(({ accountProject: _kept, ...shown }) => shown),
});
