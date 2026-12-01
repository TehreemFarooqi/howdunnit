import type { NotesConsent } from '../../../shared/types';
import type { Store } from '../../brain/index/store';
import { NoteTree } from '../../brain/understand/tree';
import { isRecord, readJsonOr } from '../../brain/model/json';

// The reading side of the project's agreement and the one rule "this project's notes can be used". It is kept apart from
// the notes service, which owns the build and is the only writer of the record, so the answer path does not load the build.

export const CONSENT_KEY = 'notes-consent';

/** What the stored consent record holds: an agreement (on or off), no record, or a record that cannot be read as one. */
export type ConsentRecord = { kind: 'record'; consent: NotesConsent } | { kind: 'none' } | { kind: 'unreadable' };

/** The stored record names what was agreed. It is an agreement only when it says `on` and says the agreement covers the history; `on: false` is off; anything else is not a record of an agreement. */
const isStoredConsent = (v: unknown): v is { on: boolean } =>
  isRecord(v) && (v.on === false || (v.on === true && v.history === true));

export function consentRecord(store: Store): ConsentRecord {
  const raw = store.meta.get(CONSENT_KEY);
  if (raw === undefined || raw === '') return { kind: 'none' };
  const v = readJsonOr<{ on: boolean } | null>(raw, isStoredConsent, null);
  return v ? { kind: 'record', consent: { on: v.on } } : { kind: 'unreadable' };
}

/** The agreement on record, or null: no record, or one that cannot be read (never taken as an agreement). */
export function readConsent(store: Store): NotesConsent | null {
  const r = consentRecord(store);
  return r.kind === 'record' ? r.consent : null;
}

/**
 * The one rule for "this project's notes can be used": the agreement is on record and at least one page is written. An answer,
 * a meeting and a meeting preparation use the notes only then, and asking and starting a meeting are offered and allowed only then.
 */
export function notesInUse(store: Store): boolean {
  return readConsent(store)?.on === true && new NoteTree(store).count() > 0;
}
