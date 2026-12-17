import type { AppView, SettingsSectionId, ShowViewRequest } from '../../shared/types';

export interface ViewState {
  view: AppView;
  /** The view the settings toggle returns to. */
  previous: Exclude<AppView, 'setup'>;
  section: SettingsSectionId;
  /** Counts requests to point at the speech-to-text key; the field reacts to each change. */
  sttFocus: number;
  /** The highest request the field has acted on; a request is pending only while `sttFocus` is above it. */
  sttFocusDone: number;
  /** The project the before-you-start screen is for (its name), set by Start meeting on its card. */
  meetingProject: string;
  /** The same project's id, which the screen hands to main with every call. */
  meetingProjectId: string;
  /** The project whose card opened the Ask view, or null when it was opened without one (the shortcut, main's request): then the active project is used. */
  askProjectId: string | null;
  /**
   * Set when Start meeting was pressed with no transcription key stored: Settings, Transcription is open for that project's sake, with a
   * banner naming it. `added` is true once the key has had a good test. Any other way out of Settings drops it.
   */
  keyBanner: KeyBanner | null;
}

export interface KeyBanner {
  project: string;
  projectId: string;
  added: boolean;
}

export type ViewAction =
  | { type: 'go'; view: Exclude<AppView, 'setup'>; section?: SettingsSectionId }
  | { type: 'toggle-settings' }
  | { type: 'ask-project'; projectId: string }
  | { type: 'start-meeting'; project: string; projectId: string }
  | { type: 'start-meeting-needs-key'; project: string; projectId: string }
  | { type: 'key-tested' }
  | { type: 'back-to-meeting' }
  | { type: 'meeting-agreed' }
  | { type: 'show'; request: ShowViewRequest }
  | { type: 'finish-setup' }
  | { type: 'stt-focus-done'; upTo: number };

const SECTIONS: readonly SettingsSectionId[] = [
  'answers',
  'transcription',
  'meetings',
  'meeting-bar',
  'appearance',
  'shortcuts',
  'about',
];
const SHOWN_VIEWS = ['home', 'ask', 'settings'] as const;

export function initialView(setupDone: boolean): ViewState {
  return {
    view: setupDone ? 'home' : 'setup',
    previous: 'home',
    section: 'answers',
    sttFocus: 0,
    sttFocusDone: 0,
    meetingProject: '',
    meetingProjectId: '',
    askProjectId: null,
    keyBanner: null,
  };
}

function withView(s: ViewState, view: AppView): ViewState {
  if (view === 'settings') return { ...s, view };
  // Any way out of Settings other than "Back to the meeting" drops the banner; nothing was started.
  return view === 'setup' ? { ...s, view, keyBanner: null } : { ...s, view, previous: view, keyBanner: null };
}

export function viewReducer(s: ViewState, a: ViewAction): ViewState {
  switch (a.type) {
    case 'go': {
      // Opening Ask this way names no project: it uses the active one.
      const next = a.view === 'ask' ? { ...withView(s, a.view), askProjectId: null } : withView(s, a.view);
      return a.section ? { ...next, section: a.section } : next;
    }
    case 'ask-project':
      return { ...withView(s, 'ask'), askProjectId: a.projectId };
    case 'start-meeting':
      return { ...withView(s, 'meeting'), meetingProject: a.project, meetingProjectId: a.projectId };
    case 'start-meeting-needs-key':
      return {
        ...s,
        view: 'settings',
        previous: s.view === 'settings' || s.view === 'setup' ? s.previous : s.view,
        section: 'transcription',
        keyBanner: { project: a.project, projectId: a.projectId, added: false },
      };
    case 'key-tested':
      return s.keyBanner ? { ...s, keyBanner: { ...s.keyBanner, added: true } } : s;
    case 'back-to-meeting':
      return s.keyBanner
        ? { ...withView(s, 'meeting'), meetingProject: s.keyBanner.project, meetingProjectId: s.keyBanner.projectId }
        : s;
    case 'meeting-agreed':
      // A late reply of the start call: the person goes back to Home only if the before-you-start screen is still what they are looking at.
      return s.view === 'meeting' ? withView(s, 'home') : s;
    case 'toggle-settings':
      if (s.view === 'settings') return { ...s, view: s.previous, keyBanner: null };
      return { ...s, view: 'settings', previous: s.view === 'setup' ? s.previous : s.view };
    case 'show': {
      const next =
        a.request.view === 'ask' ? { ...withView(s, 'ask'), askProjectId: null } : withView(s, a.request.view);
      return {
        ...next,
        section: a.request.section ?? s.section,
        sttFocus: a.request.view === 'settings' && a.request.focus === 'stt-key' ? s.sttFocus + 1 : s.sttFocus,
      };
    }
    case 'finish-setup':
      // A key-focus request that arrived during setup is dropped: its moment has passed.
      return { ...s, view: 'home', previous: 'home', sttFocusDone: s.sttFocus, keyBanner: null };
    case 'stt-focus-done':
      return { ...s, sttFocusDone: Math.max(s.sttFocusDone, a.upTo) };
  }
}

/** The request number the transcription key field should act on now, or 0 when every request has been acted on. */
export function pendingSttFocus(s: ViewState): number {
  return s.sttFocus > s.sttFocusDone ? s.sttFocus : 0;
}

/** What the shell shows: setup whenever the user is not setupDone, and never setup once they are. */
export function effectiveView(s: ViewState, setupDone: boolean): AppView {
  if (!setupDone) return 'setup';
  return s.view === 'setup' ? 'home' : s.view;
}

/**
 * Whether the Ask view is on the page and on screen. Once shown it stays mounted (hidden when another view is current), so an answer
 * being written carries on and is still there on return. `shownBefore` is what the shell remembered; `shown` is what to remember next.
 */
export function askPresence(
  shownBefore: boolean,
  view: AppView,
): { shown: boolean; mounted: boolean; visible: boolean } {
  const visible = view === 'ask';
  const shown = shownBefore || visible;
  return { shown, mounted: shown, visible };
}

/**
 * The ask box is keyed by the active project and the account block: another project, or a change in what the account allows (signed out,
 * signed in again), starts a clean box and ends an answer in flight, so an answer's refusal never outlasts the state it was about.
 */
export const askBoxKey = (activeProjectId: string | null, accountBlock: string | null = null): string =>
  `${activeProjectId ?? 'none'}${accountBlock === null ? '' : `|${accountBlock}`}`;

/**
 * The project the Ask view shows and asks about: the one whose card opened it, whatever the page's settings say yet (the settings event can
 * arrive after the view opens), else the active project. A requested project that is no longer in the list is ignored.
 */
export function askProjectId(
  projects: readonly { id: string }[],
  activeProjectId: string | null,
  requestedId: string | null,
): string | null {
  return requestedId !== null && projects.some((p) => p.id === requestedId) ? requestedId : activeProjectId;
}

/** A request from main to show a view, or null for anything that is not exactly that. */
export function parseShowView(payload: unknown): ShowViewRequest | null {
  if (typeof payload !== 'object' || payload === null || Array.isArray(payload)) return null;
  const o = payload as Record<string, unknown>;
  for (const key of Object.keys(o)) if (key !== 'view' && key !== 'section' && key !== 'focus') return null;
  if (!(SHOWN_VIEWS as readonly unknown[]).includes(o.view)) return null;
  const req: ShowViewRequest = { view: o.view as ShowViewRequest['view'] };
  if (o.section !== undefined) {
    if (!(SECTIONS as readonly unknown[]).includes(o.section)) return null;
    req.section = o.section as SettingsSectionId;
  }
  if (o.focus !== undefined) {
    if (o.focus !== 'stt-key') return null;
    req.focus = 'stt-key';
  }
  return req;
}

/**
 * What Start meeting on a project does. With a transcription key stored it opens the before-you-start screen; with none it opens Settings,
 * Transcription, with a banner for this project. Whether a key is stored is main's answer (`needsKey` in the words it writes for the
 * project), the one rule that also decides whether the agreement is accepted; the page does not repeat it. Nothing is sent or started either
 * way: the agreement is given only on the screen. A failed read opens the screen, which reads the words itself and says what went wrong.
 */
export async function routeStartMeeting(
  api: { meetingDisclosure: (projectId: string) => Promise<{ needsKey: boolean }> },
  project: { id: string; name: string },
  dispatch: (a: ViewAction) => void,
): Promise<void> {
  const needsKey = await api.meetingDisclosure(project.id).then(
    (d) => d.needsKey,
    () => false,
  );
  dispatch(
    needsKey
      ? { type: 'start-meeting-needs-key', project: project.name, projectId: project.id }
      : { type: 'start-meeting', project: project.name, projectId: project.id },
  );
}
