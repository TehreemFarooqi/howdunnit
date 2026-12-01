import type { ProjectCardProps } from '../../../../src/renderer/app/home/ProjectCard';
declare const p: ProjectCardProps['project'];
const noop = (): void => undefined;
// The card takes no starting state from outside: tests draw ProjectCardView with explicit state.
// prettier-ignore
// @ts-expect-error initialMenuOpen is gone
export const a: ProjectCardProps = { project: p, notes: null, progress: null, onChanged: noop, onAsk: noop, onPrepare: noop, initialMenuOpen: true };
// prettier-ignore
// @ts-expect-error now is gone: the card reads the clock
export const b: ProjectCardProps = { project: p, notes: null, progress: null, onChanged: noop, onAsk: noop, onPrepare: noop, now: 0 };
