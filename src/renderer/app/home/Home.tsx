import React, { useEffect, useReducer, useRef, useState } from 'react';
import type { IndexProgress, NotesStatus, ProjectInfo } from '../../../shared/types';
import { cleanIpcError } from '../../common/format';
import { Mark } from '../../common/design/Icon';
import { ConnectError } from './ConnectError';
import { EmptyHome } from './EmptyHome';
import { afterSheetClose } from '../focus';
import { PrepareSheet } from './PrepareSheet';
import { buildRequest, prepareReducer } from './prepare-flow';
import { ProjectCard } from './ProjectCard';
import { MissingBanner } from './MissingBanner';
import { homeKeyBanner } from './project-card';
import { LOAD_ERROR, type ProjectsState } from './useProjects';

export interface HomeViewProps {
  projects: ProjectInfo[];
  notes: Record<string, NotesStatus>;
  /** Projects whose status failed to load several times in a row. */
  unavailable?: Record<string, boolean>;
  progress: IndexProgress | null;
  connecting: boolean;
  connectError: string | null;
  onConnect: () => void;
  onChanged: () => void;
  /** Ask a question was pressed on a card: the page opens the Ask view for that project. */
  onAsk: (projectId: string) => void;
  /** Open the prepare sheet for a project (the card's fixes that need consent). */
  onPrepare: (projectId: string) => void;
  /** A project was removed (its card is gone). */
  onRemoved?: (projectId: string) => void;
  /** Start meeting was pressed on a card: the page shows the before-you-start screen. */
  onStartMeeting?: (projectId: string, projectName: string) => void;
  /** Settings, Answers: the banner's button when no answers key is usable. */
  onOpenSettings?: () => void;
  /** Why the last meeting ended, when it ended with a reason; shown above the cards until dismissed or a meeting is started. */
  ended?: string | null;
  /** The notice is an alert only on the first render that shows it; after that it is plain text. */
  endedAlert?: boolean;
  /** Called once the notice has been drawn as an alert, so the page can say it was announced. */
  onEndedShown?: () => void;
  onDismissEnded?: () => void;
  /** The prepare sheet, when open. The page behind it is inert, so a screen reader sees one primary button. */
  sheet?: React.ReactNode;
}

/** What Home draws, from plain props: the empty state, or a header with the connect button above one card per project, in list order. */
export function HomeView({
  projects,
  notes,
  unavailable = {},
  progress,
  connecting,
  connectError,
  onConnect,
  onChanged,
  onAsk,
  onPrepare,
  onStartMeeting,
  onOpenSettings,
  ended = null,
  endedAlert = false,
  onEndedShown,
  onDismissEnded = () => undefined,
  onRemoved,
  sheet = null,
}: HomeViewProps): React.JSX.Element {
  if (projects.length === 0) {
    return (
      <>
        {ended !== null && (
          <MeetingEndedNotice
            message={ended}
            onDismiss={onDismissEnded}
            alert={endedAlert}
            onShown={onEndedShown}
            floating
          />
        )}
        <EmptyHome onConnect={onConnect} connecting={connecting} connectError={connectError} inert={sheet !== null} />
        {sheet}
      </>
    );
  }
  const banner = homeKeyBanner(projects.map((p) => notes[p.id] ?? null));
  return (
    <>
      <div className="home" data-testid="home" tabIndex={-1} inert={sheet !== null}>
        <div className="home__list">
          <div className="home__header">
            <h1 className="display-m home__heading" tabIndex={-1} data-view-heading>
              Projects
            </h1>
            {/* Picks the folder, then opens the prepare sheet: the person agrees there. */}
            <button
              className="hd-btn hd-btn--secondary"
              data-testid="connect-project"
              disabled={connecting}
              onClick={onConnect}
            >
              Connect new project
            </button>
          </div>
          {banner !== null && (
            // One banner for every project: the cards only say what is missing, short, beside what is greyed out.
            <MissingBanner
              needs={banner.needs}
              provider={banner.provider}
              onOpenSettings={onOpenSettings}
              textTestId="key-missing"
              buttonTestId="open-settings-key"
            />
          )}
          {connectError && <ConnectError message={connectError} />}
          {ended !== null && (
            <MeetingEndedNotice message={ended} onDismiss={onDismissEnded} alert={endedAlert} onShown={onEndedShown} />
          )}
          {projects.map((p) => (
            <ProjectCard
              key={p.id}
              project={p}
              notes={notes[p.id] ?? null}
              statusFailed={unavailable[p.id] === true}
              progress={progress}
              onChanged={onChanged}
              onAsk={onAsk}
              onPrepare={onPrepare}
              onStartMeeting={onStartMeeting}
              onRemoved={onRemoved}
            />
          ))}
        </div>
      </div>
      {sheet}
    </>
  );
}

/**
 * Why a meeting ended, when it ended with a reason. It stays until it is dismissed or the next meeting is started. The sentence is an alert
 * only on the first render that shows it (`alert`), so a screen reader hears it once and not again on every return to Home; Dismiss is
 * outside the alert, so it is not read as part of it.
 */
export function MeetingEndedNotice({
  message,
  onDismiss,
  alert = false,
  onShown,
  floating = false,
}: {
  message: string;
  onDismiss: () => void;
  alert?: boolean;
  onShown?: () => void;
  floating?: boolean;
}): React.JSX.Element {
  useEffect(() => {
    if (alert) onShown?.();
  }, [alert, onShown]);
  return (
    <div
      className={floating ? 'hd-card home__ended home__ended--floating' : 'hd-card home__ended'}
      data-testid="meeting-ended"
    >
      <p
        className="body-s hd-error home__ended-text"
        role={alert ? 'alert' : undefined}
        data-testid="meeting-ended-text"
      >
        <Mark kind="cross" size={14} />
        <span>{message}</span>
      </p>
      <button
        type="button"
        className="hd-btn hd-btn--link hd-btn--sm"
        data-testid="meeting-ended-dismiss"
        onClick={onDismiss}
      >
        Dismiss
      </button>
    </div>
  );
}

/** Shown in place of the list while the projects cannot be read: in the page container, under the same heading, so it sits where the list would. */
export function HomeLoadError(): React.JSX.Element {
  return (
    <div className="home">
      <div className="home__list">
        <h1 className="display-m home__heading" tabIndex={-1} data-view-heading>
          Projects
        </h1>
        <p className="hd-error home__error" role="alert" data-testid="home-load-error">
          <Mark kind="cross" size={14} />
          <span className="home__error-text">{LOAD_ERROR}</span>
        </p>
      </div>
    </div>
  );
}

/** `projects`: the shell's one reader of the projects and their statuses (useProjects); Home reads again through its `refresh` after it changes one. */
/** `onSheetOpen` tells the shell when the prepare sheet is open, so it can make the header inert too. */
export function Home({
  onAsk,
  onStartMeeting,
  onOpenSettings,
  ended,
  endedAlert,
  onEndedShown,
  onDismissEnded,
  projects: read,
  onSheetOpen,
}: {
  onAsk: (projectId: string) => void;
  onStartMeeting: (projectId: string, projectName: string) => void;
  onOpenSettings: () => void;
  ended: string | null;
  endedAlert: boolean;
  onEndedShown: () => void;
  onDismissEnded: () => void;
  projects: ProjectsState;
  onSheetOpen?: (open: boolean) => void;
}): React.JSX.Element | null {
  const { projects, notes, unavailable, progress, loaded, loadError, refresh } = read;
  const [flow, dispatch] = useReducer(prepareReducer, { step: 'idle' });
  const [connectError, setConnectError] = useState<string | null>(null);
  // The control that opened the sheet, so focus goes back to it on close.
  const opener = useRef<HTMLElement | null>(null);
  /** Where it came from: a menu item is gone by the time the sheet closes, so its card's menu button stands in. */
  const openedFrom = useRef<'menu-item' | 'control' | 'none'>('none');
  const menuOwner = useRef<HTMLElement | null>(null);
  const removed = useRef<string | null>(null);
  const submitting = useRef(false);
  const wasOpen = useRef(false);

  const sheetOpen = flow.step === 'sheet' || flow.step === 'submitting';
  useEffect(() => {
    onSheetOpen?.(sheetOpen);
    return () => onSheetOpen?.(false);
  }, [sheetOpen, onSheetOpen]);
  useEffect(() => {
    if (sheetOpen) {
      wasOpen.current = true;
      return;
    }
    if (!wasOpen.current) return;
    wasOpen.current = false;
    const where = afterSheetClose({ from: openedFrom.current, openerConnected: opener.current?.isConnected === true });
    const page = document.querySelector<HTMLElement>('[data-testid="home"], [data-testid="home-empty"]');
    const owner = menuOwner.current?.isConnected ? menuOwner.current : page;
    const target = where === 'menu-button' ? owner : where === 'opener' ? opener.current : page;
    target?.focus();
  }, [sheetOpen]);

  // A removed project's card is gone: focus goes to the connect button once the list shows that.
  useEffect(() => {
    if (removed.current === null || projects.some((p) => p.id === removed.current)) return;
    removed.current = null;
    document.querySelector<HTMLElement>('[data-testid="connect-project"]')?.focus();
  }, [projects]);

  const remember = (): void => {
    const el = document.activeElement instanceof HTMLElement ? document.activeElement : null;
    opener.current = el;
    openedFrom.current = el === null ? 'none' : el.closest('.project-card__list') ? 'menu-item' : 'control';
    menuOwner.current = el?.closest('.project-card')?.querySelector<HTMLElement>('[data-testid="card-menu"]') ?? null;
  };

  /** Ask main for the words of the sheet and show them. Nothing is written or sent by this. */
  const openSheet = async (projectId: string): Promise<void> => {
    try {
      const disclosure = await window.howdunnit.projectDisclosure(projectId);
      dispatch({ type: 'opened', projectId, disclosure });
    } catch (err) {
      setConnectError(cleanIpcError(err));
      dispatch({ type: 'cancelled' });
    }
  };

  const connect = async (): Promise<void> => {
    if (flow.step !== 'idle') return;
    setConnectError(null);
    remember();
    dispatch({ type: 'pick' });
    try {
      // The folder picker runs in main. A picked folder becomes a project at once ("Not read yet"); nothing is read or sent until the sheet is agreed.
      const picked = await window.howdunnit.projectPick();
      if (!picked) {
        dispatch({ type: 'cancelled' });
        return;
      }
      await refresh();
      await openSheet(picked.id);
    } catch (err) {
      setConnectError(cleanIpcError(err));
      dispatch({ type: 'cancelled' });
      await refresh();
    }
  };

  const prepareFromCard = (projectId: string): void => {
    if (flow.step !== 'idle') return;
    setConnectError(null);
    remember();
    void openSheet(projectId);
  };

  const submit = async (): Promise<void> => {
    if (flow.step !== 'sheet' || submitting.current) return;
    const req = buildRequest(flow);
    if (!req) return;
    submitting.current = true;
    dispatch({ type: 'submit' });
    try {
      await window.howdunnit.projectPrepare(req);
      dispatch({ type: 'done' });
    } catch (err) {
      dispatch({ type: 'failed', message: cleanIpcError(err) });
    } finally {
      submitting.current = false;
      await refresh();
    }
  };

  if (!loaded) return loadError ? <HomeLoadError /> : null;
  const sheet =
    flow.step === 'sheet' || flow.step === 'submitting' ? (
      <PrepareSheet
        disclosure={flow.disclosure}
        error={flow.step === 'sheet' ? flow.error : null}
        submitting={flow.step === 'submitting'}
        onPrepare={() => void submit()}
        onCancel={() => dispatch({ type: 'close' })}
      />
    ) : null;
  return (
    <HomeView
      projects={projects}
      notes={notes}
      unavailable={unavailable}
      progress={progress}
      connecting={flow.step !== 'idle'}
      connectError={connectError}
      onConnect={() => void connect()}
      onChanged={() => void refresh()}
      onAsk={onAsk}
      onPrepare={prepareFromCard}
      onStartMeeting={onStartMeeting}
      onOpenSettings={onOpenSettings}
      ended={ended}
      endedAlert={endedAlert}
      onEndedShown={onEndedShown}
      onDismissEnded={onDismissEnded}
      onRemoved={(id) => {
        removed.current = id;
        void refresh();
      }}
      sheet={sheet}
    />
  );
}
