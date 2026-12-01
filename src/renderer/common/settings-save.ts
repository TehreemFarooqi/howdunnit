import { cleanIpcError } from './format';

/** The sentence shown when main rejected a change of settings, in either window. */
export const settingsSaveMessage = (err: unknown): string => `Setting not saved: ${cleanIpcError(err)}`;

export interface SettingsSaverParts<P> {
  /** Shows the change at once, before main has answered. */
  apply: (patch: P) => void;
  /** Sends the change to main; rejects when main refuses it. */
  send: (patch: P) => Promise<unknown>;
  /** Puts back what main holds, after a refusal. A failure to read it is not reported. */
  readBack: () => Promise<void>;
  /** Shows the refusal sentence, or null to clear it. */
  setError: (message: string | null) => void;
}

/**
 * One way both windows write a setting: the change shows at once, and a refusal shows main's sentence and puts back what main holds.
 * Writes can overlap, and a reply can arrive after a later write began, so only the latest write may show a sentence or read back:
 * an older refusal would otherwise put a stale line over a newer success, or an old value over the newer one the user is looking at.
 * `hush` ends the lines of every write made so far (the panel that shows them has closed); a refusal still reads back.
 */
export function createSettingsSaver<P>(parts: SettingsSaverParts<P>): {
  save: (patch: P) => Promise<void>;
  hush: () => void;
} {
  let latest = 0;
  let hushedThrough = 0;
  return {
    save: async (patch) => {
      const mine = ++latest;
      parts.setError(null);
      parts.apply(patch);
      try {
        await parts.send(patch);
      } catch (err) {
        if (mine !== latest) return;
        if (mine > hushedThrough) parts.setError(settingsSaveMessage(err));
        await parts.readBack().catch(() => undefined);
      }
    },
    hush: () => {
      hushedThrough = latest;
      parts.setError(null);
    },
  };
}
