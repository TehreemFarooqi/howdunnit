import type { NotesBuildDeps } from '../../../../../src/main/services/notes/build/types';
declare const deps: NotesBuildDeps;
// @ts-expect-error a page rewrite is rebuildPage, not a flag of the build
export const page = deps.pageOnly;
// @ts-expect-error the settings page rewrite is rebuildSettingsPage, not a flag of the build
export const settings = deps.settingsOnly;
