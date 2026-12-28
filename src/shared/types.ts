// The types main, preload and the windows share. Each lives in the file of its domain under types/; import them from here.
export type * from './types/settings';
export type * from './types/llm';
export type * from './types/answer';
export type * from './types/project';
export type * from './types/meeting';
export type * from './types/audio-test';
export type * from './types/account';

/**
 * The state of the paid Mac app's updates (T40). `unavailable`: this build does not update itself. `outside-applications`: it would, and
 * cannot from where it is. `ready`: a newer version is downloaded and is installed at the next quit.
 */
export type UpdateState =
  'unavailable' | 'outside-applications' | 'idle' | 'checking' | 'downloading' | 'ready' | 'failed';

export interface UpdateStatus {
  state: UpdateState;
  /** The ready version, when it is a plain version number. */
  version: string | null;
  /** When a check last worked, in milliseconds since 1970. */
  lastCheckAt: number | null;
}

/** What stands in the way of a restart. */
export type UpdateBlock = 'meeting' | 'preparing';

export type UpdateRestartResult = { ok: true } | { ok: false; reason: UpdateBlock | 'not-ready' };
