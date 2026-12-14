// Which build this is. The GitHub build has no Howdunnit account at all; the Store build has one. Decided when the app is built
// (HOWDUNNIT_FLAVOUR=store), never at run time, so nothing a user or a page changes can turn it on.
export type Flavour = 'github' | 'store';

declare const __HOWDUNNIT_FLAVOUR__: string;

// The headless brain CLI runs through tsx, which defines no constant: a missing one is the GitHub build.
export const FLAVOUR: Flavour =
  typeof __HOWDUNNIT_FLAVOUR__ !== 'undefined' && __HOWDUNNIT_FLAVOUR__ === 'store' ? 'store' : 'github';

/** True only in the Store build. Gate every account feature on this. */
export const accountAvailable = (): boolean => FLAVOUR === 'store';
