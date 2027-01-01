import type { Store } from '../../index/store';

// What is kept in the index about a guide beside its notes. It is text about the project and records of that text, so it
// goes when the notes are deleted.

/** The first guide of a project is no note before a part of it is there: until then what came of it is kept under this. */
export const GUIDE_HELD_KEY = 'guide-held';
/** The parts and chapters the latest opening asks for that are not stored since. */
export const GUIDE_DUE_KEY = 'guide-due';
/** A room for code that requests were refused at, halved: kept so that a later run asks within it at once. */
export const GUIDE_ROOM_KEY = 'guide-room';
/**
 * The parts, by id, and the closing chapters, by title, that hold a fixed text because the provider declined to write them.
 */
export const GUIDE_DECLINED_KEY = 'guide-declined';
export const declinedIds = (store: Store): string[] =>
  JSON.parse(store.meta.get(GUIDE_DECLINED_KEY) ?? '[]') as string[];
/**
 * The pages the provider declined to write again when asked about each alone, by note id, with what each rests on as it was
 * then: such a page stays out of date and is not asked about until one of those changes.
 */
export const GUIDE_UNREWRITTEN_KEY = 'guide-unrewritten';
export const unrewritten = (store: Store): Record<string, Array<[rel: string, hash: string]>> =>
  JSON.parse(store.meta.get(GUIDE_UNREWRITTEN_KEY) ?? '{}') as Record<string, Array<[string, string]>>;
/** The titles of the parts that left with their files and that the opening was not written again about. */
export const GUIDE_GONE_KEY = 'guide-gone';
