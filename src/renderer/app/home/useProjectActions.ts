import { useEffect, useReducer, useRef, useState, type KeyboardEvent } from 'react';
import type { CatchUpResult, NotesStatus, ProjectInfo } from '../../../shared/types';
import { cleanIpcError } from '../../common/format';
import { useDismiss } from '../../common/useDismiss';
import { afterCardButtonChange, afterConfirm, type ConfirmKind } from '../focus';
import type { CardHandlers, CardRefs, CardUi } from './ProjectCardView';
import {
  confirmReducer,
  escapeTarget,
  FIX_ACTION,
  startMeetingFromCard,
  stopCall,
  type CardView,
  type CatchUpClick,
  type FixKind,
  type StopKind,
} from './project-card';

/** Focus the element marked data-autofocus inside a container. */
const focusFirst = (container: HTMLElement | null): void =>
  container?.querySelector<HTMLElement>('[data-autofocus="true"]')?.focus();

export interface ProjectActionsOptions {
  project: ProjectInfo;
  notes: NotesStatus | null;
  view: CardView;
  onChanged: () => void;
  /** Ask a question was pressed: the page opens the Ask view for this project. */
  onAsk: (projectId: string) => void;
  /** Open the prepare sheet for this project. The agreement is given there, never on the card. */
  onPrepare: (projectId: string) => void;
  /** Start meeting was pressed: the page shows the before-you-start screen for this project. */
  onStartMeeting: (projectId: string, projectName: string) => void;
  /** A removal worked: the card is about to go, so the page takes focus. */
  onRemoved?: (projectId: string) => void;
}

/** The state of one Home card, the calls its buttons make and the refs focus moves between. The view draws it and decides nothing. */
export function useProjectActions({
  project: p,
  notes,
  view,
  onChanged,
  onAsk,
  onPrepare,
  onStartMeeting,
  onRemoved,
}: ProjectActionsOptions): { ui: CardUi; on: CardHandlers; refs: CardRefs } {
  const [menuOpen, setMenuOpen] = useState(false);
  const [confirm, dispatchConfirm] = useReducer(confirmReducer, 'idle');
  const [coverageOpen, setCoverageOpen] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [working, setWorking] = useState(false);
  /** What the last catch-up found and did; it stays until the next action and is not stored. */
  const [catchUp, setCatchUp] = useState<CatchUpResult | null>(null);
  /** The last build result the card saw when the catch-up was pressed; a status that still holds it is older than the click. */
  const [click, setClick] = useState<CatchUpClick | undefined>(undefined);
  const lastSeen = useRef<NotesStatus['last']>(notes?.last ?? null);
  lastSeen.current = notes?.last ?? null;
  /** The stop kind that was pressed. Stop shows Stopping only while the card still has that kind. */
  const [stopping, setStopping] = useState<StopKind | null>(null);
  /** The card's button that has the focus, or had it until it was greyed out or removed. */
  const held = useRef<HTMLButtonElement | null>(null);
  const heading = useRef<HTMLHeadingElement>(null);
  const menu = useRef<HTMLDivElement>(null);
  const menuButton = useRef<HTMLButtonElement>(null);
  const workingRef = useRef(false);
  const confirmRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    if (view.stop === null) setStopping(null);
  }, [view.stop]);

  // After every draw: the button with the focus may just have gone or been greyed out.
  useEffect(() => {
    const active = document.activeElement;
    const elsewhere = active !== null && active !== document.body && active !== held.current;
    if (afterCardButtonChange(held.current, elsewhere) !== 'heading') return;
    held.current = null;
    heading.current?.focus();
  });

  // A question that opens takes focus: the safe choice.
  useEffect(() => {
    if (confirm !== 'idle') focusFirst(confirmRef.current);
  }, [confirm]);

  // A click anywhere else closes the menu.
  useDismiss(() => setMenuOpen(false), { inside: [menu], escape: false, enabled: menuOpen });

  /** One action at a time per card: a double click starts one job. */
  const run = async (fn: () => Promise<unknown>): Promise<boolean> => {
    if (workingRef.current) return false;
    let ok = true;
    workingRef.current = true;
    setWorking(true);
    setError(null);
    setCatchUp(null);
    try {
      await fn();
    } catch (err) {
      ok = false;
      setError(cleanIpcError(err));
    } finally {
      workingRef.current = false;
      setWorking(false);
      onChanged();
    }
    return ok;
  };

  const focusMenuButton = (): void => menuButton.current?.focus();

  /** After a confirmed question: a removal that failed goes back to the menu button; a removal that worked leaves no card, so the page takes focus. */
  const settled = (kind: ConfirmKind, ok: boolean): void => {
    if (afterConfirm(kind, ok) === 'menu-button') focusMenuButton();
    else onRemoved?.(p.id);
  };

  /** Close the menu and run the choice. A choice that opens nothing else gives focus back to the menu button. */
  const choose = (action: () => void, opensMore = false): void => {
    setMenuOpen(false);
    action();
    if (!opensMore) focusMenuButton();
  };

  const go: Record<Exclude<typeof confirm, 'idle'>, () => Promise<void>> = {
    remove: () => run(() => window.howdunnit.projectRemove(p.id)).then((ok) => settled('remove', ok)),
  };

  // Fixes that need consent open the sheet (FIX_ACTION); continuing a build under consent already given starts it directly;
  // catching up reads the project again and rewrites what went out of date, under the consent main already holds.
  const fix = (kind: FixKind): void => {
    const action = FIX_ACTION[kind];
    if (action === 'sheet') {
      onPrepare(p.id);
      return;
    }
    if (action === 'build') {
      void run(() => window.howdunnit.notesBuild(p.id));
      return;
    }
    void run(async () => {
      const before = lastSeen.current;
      const result = await window.howdunnit.projectCatchUp(p.id);
      setClick({ last: before });
      setCatchUp(result);
    });
  };

  /** Stop has its own call and its own failure line: it does not clear the catch-up line or lock the other controls. */
  const stop = async (): Promise<void> => {
    if (view.stop === null || stopping === view.stop) return;
    setStopping(view.stop);
    try {
      await stopCall(view.stop, p.id, window.howdunnit);
    } catch (err) {
      setStopping(null);
      setError(cleanIpcError(err));
    } finally {
      onChanged();
    }
  };

  const on: CardHandlers = {
    toggleMenu: () => setMenuOpen((o) => !o),
    showCoverage: () => choose(() => setCoverageOpen((o) => !o)),
    askRemove: () => choose(() => dispatchConfirm({ type: 'ask-remove' }), true),
    confirmYes: () => {
      if (confirm === 'idle') return;
      dispatchConfirm({ type: 'keep' });
      void go[confirm]();
    },
    confirmNo: () => {
      dispatchConfirm({ type: 'keep' });
      focusMenuButton();
    },
    fix,
    stop: () => void stop(),
    focusIn: (target) => {
      held.current = target.tagName === 'BUTTON' ? (target as HTMLButtonElement) : null;
    },
    focusOut: (target) => {
      // A blur of a button being removed or greyed out is not the person moving on.
      if (target.isConnected && !(target as HTMLButtonElement).disabled) held.current = null;
    },
    ask: () =>
      void run(async () => {
        // Always: `p.active` comes from a list that can be stale, and the call is idempotent. The view is opened with this project's id.
        await window.howdunnit.projectSetActive(p.id);
        onAsk(p.id);
      }),
    startMeeting: () => startMeetingFromCard(p, onStartMeeting),
    keyDown: (e: KeyboardEvent) => {
      if (e.key !== 'Escape') return;
      const target = escapeTarget({ confirm, menu: menuOpen });
      if (target === null) return;
      if (target === 'confirm') dispatchConfirm({ type: 'escape' });
      else setMenuOpen(false);
      focusMenuButton();
    },
  };

  return {
    ui: { menuOpen, confirm, coverageOpen, error, working, catchUp, click, stopping },
    on,
    refs: { heading, menu, menuButton, confirm: confirmRef },
  };
}
