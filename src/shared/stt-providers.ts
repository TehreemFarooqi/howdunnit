// What both sides know about the speech providers the app ships: each one's id, the short name the sentences use, the name in the
// provider list, whether it needs a key and the environment variable an unpackaged run reads its key from. Main's provider objects,
// the key store, the IPC key list and the Settings key field all read this one list; a page uses the name only until main has told
// it the provider's own.

export interface SttSpec {
  readonly id: string;
  /** The vendor as a sentence names it ("Add a Deepgram key first."). */
  readonly name: string;
  /** The row in the provider list. */
  readonly displayName: string;
  readonly needsKey: boolean;
  /** Read by an unpackaged run when no key is stored. */
  readonly envKey?: string;
}

export const DEEPGRAM = {
  id: 'deepgram',
  name: 'Deepgram',
  displayName: 'Deepgram (Flux)',
  needsKey: true,
  envKey: 'DEEPGRAM_API_KEY',
} as const satisfies SttSpec;

/** Every speech provider the app ships. Adding one here is what lets its key be stored. */
export const STT_SPECS = [DEEPGRAM] as const satisfies readonly SttSpec[];

/** The ids among `specs` that keep a key in the key store: a keyless provider has no slot. */
export function keyedSttIdsOf(specs: readonly SttSpec[]): string[] {
  return specs.filter((s) => s.needsKey).map((s) => s.id);
}

/** [id, variable name] for each spec among `specs` that keeps a key and names the variable an unpackaged run reads it from. */
export function sttEnvKeysOf(specs: readonly SttSpec[]): [string, string][] {
  return specs.flatMap((s): [string, string][] => (s.needsKey && s.envKey ? [[s.id, s.envKey]] : []));
}

/** The speech providers that keep a key in the key store. */
export const KEYED_STT_IDS: readonly string[] = keyedSttIdsOf(STT_SPECS);

/** The refusal when the speech provider needs a key and has none. */
export function noKeyMessage(name: string): string {
  return `Add a ${name} key first.`;
}
