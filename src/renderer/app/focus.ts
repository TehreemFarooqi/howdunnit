import type { AppView } from '../../shared/types';
import type { MeetingStartState } from './meeting/meeting-start';

export type ConfirmKind = 'remove';

/**
 * Where focus goes after a confirmed question on a card. A removal that
 * worked leaves no card, so focus goes to the connect button ("Connect another project", or "Connect a project" when the list is empty).
 */
export function afterConfirm(kind: ConfirmKind, ok: boolean): 'menu-button' | 'connect-project' {
  return kind === 'remove' && ok ? 'connect-project' : 'menu-button';
}

/** Where focus goes when the prepare sheet closes. A menu item no longer exists then, so its card's menu button stands in for it. */
export function afterSheetClose(opened: {
  from: 'menu-item' | 'control' | 'none';
  openerConnected: boolean;
}): 'menu-button' | 'opener' | 'page' {
  if (opened.from === 'menu-item') return 'menu-button';
  return opened.from === 'control' && opened.openerConnected ? 'opener' : 'page';
}

/**
 * A card button that had the focus can go away (Stop when the build ends) or be greyed out (every action while one runs), which drops the
 * keyboard user to the page: focus then goes to the card's heading. `elsewhere` is true when another control has it by now.
 */
export function afterCardButtonChange(
  button: { isConnected: boolean; disabled: boolean } | null,
  elsewhere: boolean,
): 'heading' | 'none' {
  if (button === null || (button.isConnected && !button.disabled)) return 'none';
  return elsewhere ? 'none' : 'heading';
}

/** The first load and a change of view move focus to the view's top heading; a request that brings its own target keeps it. */
export function afterViewChange(previous: AppView | null, next: AppView, ownTarget: boolean): 'heading' | 'none' {
  if (previous === next || ownTarget) return 'none';
  return 'heading';
}

/**
 * First-run setup moves between its screens. A change of step focuses the heading (not the first draw). On the welcome page, the
 * sign-in panel appearing focuses its first control, and leaving it focuses the Sign in button.
 */
export function afterSetupMove(
  previous: { step: number; panel: boolean } | null,
  next: { step: number; panel: boolean },
): 'heading' | 'panel' | 'sign-in' | 'none' {
  if (previous === null) return 'none';
  if (previous.step !== next.step) return 'heading';
  if (previous.panel === next.panel) return 'none';
  return next.panel ? 'panel' : 'sign-in';
}

/**
 * Where focus goes on Ask when what the account allows changes (signed out, stopped, paused). The box starts afresh then. Focus that
 * was lost with the old box, or that is still on the view heading where opening the view put it, moves to the banner's first button
 * (Sign in when signed out); a control the person moved to keeps it. A server-ended session can arrive before or after the person
 * types, so both places count.
 */
export function afterAccountBlockChange(focus: 'none' | 'heading' | 'other'): 'banner' | 'none' {
  return focus === 'other' ? 'none' : 'banner';
}

/** Focus the first view heading that is on screen. A view that is still loading has none yet, so this tries again for a short while. */
export function focusViewHeading(): void {
  let tries = 0;
  const attempt = (): void => {
    const heading = Array.from(document.querySelectorAll<HTMLElement>('[data-view-heading]')).find(
      (el) => el.closest('[hidden]') === null,
    );
    if (heading) {
      heading.focus();
      return;
    }
    if (++tries < 30) requestAnimationFrame(attempt);
  };
  attempt();
}

/**
 * Where focus goes on the before-you-start screen. After a refusal (the words were read again) it moves to Start meeting once that is
 * enabled, and so does a block lifting; a switch, the first load and a retry leave it where it is.
 */
export function afterMeetingStartChange(previous: MeetingStartState, next: MeetingStartState): 'start' | 'none' {
  if (previous.step !== 'ready' || next.step !== 'ready') return 'none';
  if (next.busy !== null) return 'none';
  // A block that is gone (the sign-in landed here): Start meeting is the next thing to do.
  if (previous.disclosure.blocked && !next.disclosure.blocked) return 'start';
  return previous.busy?.kind === 'reading' && next.error !== null ? 'start' : 'none';
}
