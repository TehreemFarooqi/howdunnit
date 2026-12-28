import React, { useEffect, useReducer, useRef, useState } from 'react';
import type { IndexProgress, NotesStatus, ProjectInfo } from '../../../shared/types';
import { isAccountProviderId } from '../../../shared/providers';
import { cleanIpcError } from '../../common/format';
import { Mark } from '../../common/design/Icon';
import { ConnectError } from './ConnectError';
import { EmptyHome } from './EmptyHome';
import { afterSheetClose, focusViewHeading } from '../focus';
import { PrepareSheet } from './PrepareSheet';
import { PlanStep } from '../plans/PlanStep';
import { buildRequest, prepareReducer } from './prepare-flow';
import { ProjectCard } from './ProjectCard';
import { MissingBanner } from './MissingBanner';
import { UpdateBanner } from './UpdateBanner';
import { AccountBanner } from '../account/AccountBanner';
import { Welcome } from '../account/Welcome';
import { ACCOUNT_CARD_LINES, homeBody, isBlocked, type AccountView } from '../account/account-view';
import { homeKeyBanner } from './project-card';
import { LOAD_ERROR, type ProjectsState } from './useProjects';

/** The id on the banner's sentence, which Connect new project points at while it is greyed by a sign-out. */
const HOME_BANNER_TEXT_ID = 'home-account-block';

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
  /** What the account state says (Store build, answers on the account): Home swaps its body and shows one banner for it. `off` is every other case. */
  account?: AccountView;
  /** The stored answers provider, which the welcome page needs to know whether answers use the account. */
  provider?: string;
  /** Reads the account state again (the banner's Try again). */
  onAccountRetry?: () => void | Promise<void>;
  /** The banner of a downloaded update (the paid Mac app). */
  update?: React.ReactNode;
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
  account = 'off',
  provider = '',
  onAccountRetry = () => undefined,
  sheet = null,
  update = null,
}: HomeViewProps): React.JSX.Element | null {
  const body = homeBody(projects.length, account);
  const accountBanner = isBlocked(account) ? (
    <AccountBanner block={account} onRetry={onAccountRetry} textId={HOME_BANNER_TEXT_ID} />
  ) : null;
  if (body === 'welcome') {
    // Signed out with nothing to list: the first-run page, in place. When the sign-in lands the account state changes and this becomes the empty home.
    return <Welcome testId="home-welcome" onSignedIn={() => undefined} />;
  }
  if (body === 'empty') {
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
        <EmptyHome
          onConnect={onConnect}
          connecting={connecting}
          connectError={connectError}
          inert={sheet !== null}
          notice={
            <>
              {update}
              {accountBanner}
            </>
          }
          account={isAccountProviderId(provider)}
        />
        {sheet}
      </>
    );
  }
  const banner = accountBanner === null ? homeKeyBanner(projects.map((p) => notes[p.id] ?? null)) : null;
  return (
    <>
      <div className="home" data-testid="home" tabIndex={-1} inert={sheet !== null}>
        <div className="home__list">
          <div className="home__header">
            <h1 className="display-m home__heading" tabIndex={-1} data-view-heading>
              Projects
            </h1>
            {/* Picks the folder, then opens the prepare sheet: the person agrees there. */}
            <div className="home__connect">
              {account === 'signed-out' && (
                <span className="body-s hd-muted" id="home-connect-needs" data-testid="connect-needs">
                  {ACCOUNT_CARD_LINES['signed-out']}
                </span>
              )}
              <button
                className="hd-btn hd-btn--secondary"
                data-testid="connect-project"
                disabled={connecting || account === 'signed-out'}
                aria-describedby={account === 'signed-out' ? `home-connect-needs ${HOME_BANNER_TEXT_ID}` : undefined}
                onClick={onConnect}
              >
                Connect new project
              </button>
            </div>
          </div>
          {update}
          {accountBanner}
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
              accountBlock={isBlocked(account) ? account : null}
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
  account = 'off',
  provider = '',
  onAccountRetry,
}: {
  account?: AccountView;
  provider?: string;
  onAccountRetry?: () => void | Promise<void>;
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

  const sheetOpen = flow.step === 'sheet' || flow.step === 'submitting' || flow.step === 'plan';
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

  /** The agreement, sent. An account with no plan yet reads nothing: the plan step opens instead, and asks again once a plan is paid for. */
  const runPrepare = async (req: ReturnType<typeof buildRequest>): Promise<void> => {
    submitting.current = true;
    try {
      const outcome = await window.howdunnit.projectPrepare(req);
      dispatch(outcome.ok ? { type: 'done' } : { type: 'needs-plan' });
    } catch (err) {
      dispatch({ type: 'failed', message: cleanIpcError(err) });
    } finally {
      submitting.current = false;
      await refresh();
    }
  };

  const submit = async (): Promise<void> => {
    if (flow.step !== 'sheet' || submitting.current) return;
    const req = buildRequest(flow);
    if (!req) return;
    dispatch({ type: 'submit' });
    await runPrepare(req);
  };

  /** The plan is paid for: the prepare the person asked for goes on by itself, with the agreement they gave on the sheet. */
  const planPaid = (): void => {
    if (flow.step !== 'plan' || submitting.current) return;
    const req = buildRequest(flow);
    dispatch({ type: 'plan-paid' });
    void runPrepare(req);
  };

  // Signing in from Home lands on what was there before: focus goes to the first card's Start meeting, or to the empty home's heading.
  const lastAccount = useRef<AccountView>(account);
  useEffect(() => {
    const was = lastAccount.current;
    lastAccount.current = account;
    if (was !== 'signed-out' || account === 'signed-out' || account === 'loading') return;
    // The cards' statuses are read again after the change, so Start meeting is enabled a moment later: wait for it, then fall back to the heading.
    let tries = 0;
    const attempt = (): void => {
      const start = document.querySelector<HTMLElement>('[data-testid="start-meeting"]:not([disabled])');
      if (start) start.focus();
      else if (document.querySelector('[data-testid="project-card"]') === null) focusViewHeading();
      else if (++tries < 60) requestAnimationFrame(attempt);
      else focusViewHeading();
    };
    requestAnimationFrame(attempt);
  }, [account]);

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
    ) : flow.step === 'plan' ? (
      <PlanStep onFunded={planPaid} onCancel={() => dispatch({ type: 'close' })} />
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
      account={account}
      provider={provider}
      onAccountRetry={onAccountRetry}
      ended={ended}
      endedAlert={endedAlert}
      onEndedShown={onEndedShown}
      onDismissEnded={onDismissEnded}
      onRemoved={(id) => {
        removed.current = id;
        void refresh();
      }}
      sheet={sheet}
      update={
        <UpdateBanner preparing={projects.some((p) => p.indexing) || Object.values(notes).some((n) => n.running)} />
      }
    />
  );
}
