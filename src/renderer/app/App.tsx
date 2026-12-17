import React, { useCallback, useEffect, useReducer, useRef, useState } from 'react';
import { Home } from './home/Home';
import { AskView } from './ask/AskView';
import { SettingsView } from './settings/SettingsView';
import { useInMeeting } from './settings/useInMeeting';
import { Setup } from './setup/Setup';
import { MeetingStart } from './meeting/MeetingStart';
import { endedReducer, INITIAL_ENDED } from './meeting/ended-notice';
import { Header } from './Header';
import { Mark } from '../common/design/Icon';
import { afterViewChange, focusViewHeading } from './focus';
import { useSettings } from './useSettings';
import { useProjects } from './home/useProjects';
import { useAccountView } from './account/useAccountView';
import { homeBody } from './account/account-view';
import { keysModePatch } from './setup/setup-steps';
import {
  askPresence,
  effectiveView,
  initialView,
  parseShowView,
  pendingSttFocus,
  routeStartMeeting,
  viewReducer,
} from './view-state';

/** What the window says when the settings could not be read: the heading, the cleaned sentence with a cross, and what to do. */
export function SettingsLoadError({ message }: { message: string }): React.JSX.Element {
  return (
    <>
      <h2 className="app-fatal__title">Settings failed to load</h2>
      <p className="hd-error body-s app-fatal__error" role="alert" data-testid="settings-load-error">
        <Mark kind="cross" size={14} />
        <span className="app-fatal__error-text">{message}</span>
      </p>
      <p className="hd-muted body-s app-fatal__hint">Restart Howdunnit to try again.</p>
    </>
  );
}

export function App(): React.JSX.Element {
  const { settings, loadError, saveError, update } = useSettings();
  const [state, dispatch] = useReducer(viewReducer, true, initialView);
  // The prepare sheet is open: the header is inert too, like the page behind it.
  const [sheetOpen, setSheetOpen] = useState(false);
  // The Ask view, once shown, stays mounted so an answer being written carries on while the person looks at Home or Settings.
  const [askShown, setAskShown] = useState(false);
  // The one reader of the projects and their statuses. Home and the Ask view both show them, and the Ask view stays mounted while hidden, so a
  // reader in each would read a running job twice a second. The key changes when the settings change a project or the active one.
  const syncKey = settings ? `${settings.activeProjectId ?? ''}|${settings.projects.map((p) => p.id).join(',')}` : '';
  const projects = useProjects(syncKey);
  const refreshProjects = projects.refresh;

  // Why the last meeting ended, when it ended with a reason. It lives here, in the part of the page that lasts as long as the window, so an
  // event that arrives while another view is showing is still on Home when the person gets there (see ended-notice.ts).
  const [ended, dispatchEnded] = useReducer(endedReducer, INITIAL_ENDED);
  const endedNow = useRef(ended);
  endedNow.current = ended;
  useEffect(() => window.howdunnit.onMeetingEnded((e) => dispatchEnded({ type: 'event', message: e.message })), []);
  const onEndedShown = useCallback(() => dispatchEnded({ type: 'shown' }), []);

  useEffect(
    () =>
      window.howdunnit.onShowView((payload) => {
        const request = parseShowView(payload);
        if (request) dispatch({ type: 'show', request });
      }),
    [],
  );

  // A change of view (not the first load) moves focus to the new view's top heading, unless the request brings its own target.
  const view = settings ? effectiveView(state, settings.setupDone) : null;
  // While Settings is open it shows only what can change in a running meeting.
  const inMeeting = useInMeeting(view === 'settings');
  const lastView = useRef<typeof view>(null);
  const ownTarget = view === 'settings' && pendingSttFocus(state) !== 0;
  useEffect(() => {
    if (view === null) return;
    const act = afterViewChange(lastView.current, view, ownTarget);
    lastView.current = view;
    if (act === 'heading') focusViewHeading();
  }, [view]);

  // The account state, read once for the whole shell: Home, the Ask view and the meeting screen all show it, and each change main reports reaches all.
  const { view: account, retry: retryAccount } = useAccountView(settings?.llm.provider ?? '', view);
  /** Leaves the account for own keys: the default own-key provider, then Settings, Answers where the key goes. */
  const useOwnKeys = (): void => {
    const patch = settings ? keysModePatch(settings.llm.provider) : null;
    if (patch) void update(patch);
    dispatch({ type: 'go', view: 'settings', section: 'answers' });
  };

  // A view that shows the statuses reads them again when it is shown: storing a key in Settings has no event of its own, and the statuses say
  // whether one is missing.
  useEffect(() => {
    if (view === 'home' || view === 'ask') void refreshProjects();
  }, [view, refreshProjects]);
  // Signing in or out changes what each project's status says it needs (a sign-in), so the statuses are read again when the account changes.
  useEffect(() => {
    void refreshProjects();
  }, [account, refreshProjects]);

  if (loadError) {
    return (
      <div className="shell">
        <Header view="setup" onHome={() => undefined} onToggleSettings={() => undefined} />
        <div className="shell__view">
          <main className="app-fatal">
            <SettingsLoadError message={loadError} />
          </main>
        </div>
      </div>
    );
  }
  if (!settings || view === null) return <div className="shell" />;

  // On the welcome page (first run, or Home signed out with nothing to list) the logo leads nowhere, so it is not a control.
  const welcomeShown =
    view === 'setup' ||
    (view === 'home' && projects.loaded && homeBody(projects.projects.length, account) === 'welcome');
  const ask = askPresence(askShown, view);
  if (ask.shown && !askShown) setAskShown(true);
  return (
    <div className="shell">
      <Header
        view={view}
        onHome={() => dispatch({ type: 'go', view: 'home' })}
        onToggleSettings={() => dispatch({ type: 'toggle-settings' })}
        inert={sheetOpen}
        homeAction={!welcomeShown}
      />
      <div className="shell__view">
        {view === 'setup' && (
          <Setup
            settings={settings}
            update={update}
            saveError={saveError}
            onFinished={() => dispatch({ type: 'finish-setup' })}
          />
        )}
        {view === 'home' && (
          <Home
            onAsk={(projectId) => dispatch({ type: 'ask-project', projectId })}
            onStartMeeting={(projectId, project) =>
              void routeStartMeeting(window.howdunnit, { id: projectId, name: project }, dispatch)
            }
            onOpenSettings={() => dispatch({ type: 'go', view: 'settings', section: 'answers' })}
            ended={ended.notice?.message ?? null}
            endedAlert={!ended.announced}
            onEndedShown={onEndedShown}
            onDismissEnded={() => dispatchEnded({ type: 'dismiss' })}
            onSheetOpen={setSheetOpen}
            projects={projects}
            account={account}
            provider={settings.llm.provider}
            onUseOwnKeys={useOwnKeys}
            onAccountRetry={retryAccount}
          />
        )}
        {view === 'meeting' && (
          <MeetingStart
            settings={settings}
            update={update}
            projectName={state.meetingProject}
            projectId={state.meetingProjectId}
            onBack={() => dispatch({ type: 'go', view: 'home' })}
            onOpenSettings={() => dispatch({ type: 'go', view: 'settings', section: 'answers' })}
            onNeedsKey={() =>
              dispatch({
                type: 'start-meeting-needs-key',
                project: state.meetingProject,
                projectId: state.meetingProjectId,
              })
            }
            account={account}
            mark={() => endedNow.current.count}
            onAgreed={(markAtPress) => {
              // The notice rule always applies; the view changes only if the person is still on this screen (a late reply does not navigate).
              dispatchEnded({ type: 'agreed', nAtPress: markAtPress });
              dispatch({ type: 'meeting-agreed' });
            }}
          />
        )}
        {ask.mounted && (
          <AskView
            settings={settings}
            statuses={projects.notes}
            onHome={() => dispatch({ type: 'go', view: 'home' })}
            visible={ask.visible}
            projectId={state.askProjectId}
            onOpenSettings={() => dispatch({ type: 'go', view: 'settings', section: 'answers' })}
            onProject={(projectId) => dispatch({ type: 'ask-project', projectId })}
            account={account}
            onUseOwnKeys={useOwnKeys}
            onAccountRetry={retryAccount}
          />
        )}
        {view === 'settings' && (
          <SettingsView
            settings={settings}
            update={update}
            saveError={saveError}
            section={state.section}
            onSection={(section) => dispatch({ type: 'go', view: 'settings', section })}
            sttFocus={pendingSttFocus(state)}
            onSttFocused={(upTo) => dispatch({ type: 'stt-focus-done', upTo })}
            keyBanner={state.keyBanner}
            onKeyTested={() => dispatch({ type: 'key-tested' })}
            onBackToMeeting={() => dispatch({ type: 'back-to-meeting' })}
            inMeeting={inMeeting}
          />
        )}
      </div>
    </div>
  );
}
