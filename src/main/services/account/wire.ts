import { AccountService } from './account-service';
import { accountHost } from '../config/account-host';
import { clearAccountToken, readAccountToken, writeAccountToken } from './account-token';
import { answerLog } from '../feedback/answer-log';
import { onAccountSessionRefused } from '../llm/account-refusal-watch';
import { findHandBackArg, registerAccountProtocol } from './protocol';

export interface WireAccountDeps {
  /** `accountAvailable()`: only the Store build has an account. */
  flavourOn: boolean;
  app: Parameters<typeof registerAccountProtocol>[0];
  rt: Parameters<typeof registerAccountProtocol>[1];
  openExternal(url: string): Promise<void>;
  fetch: typeof fetch;
  now(): number;
  meetingActive(): boolean;
  /** Called when the signed-in state changes, so pages can ask for it again. */
  onChange(): void;
}

/**
 * Store build only: registers `howdunnit://`, builds the account service, and hands it a link found on this launch's own arguments.
 * The GitHub build registers nothing and gets null. The caller passes later links (second launches) to `acceptLink`.
 */
export function wireAccount(d: WireAccountDeps): AccountService | null {
  if (!d.flavourOn) return null;
  registerAccountProtocol(d.app, d.rt);
  const service = new AccountService({
    openExternal: d.openExternal,
    fetch: d.fetch,
    now: d.now,
    host: accountHost,
    readToken: () => readAccountToken(accountHost()),
    // A session that ends or changes takes the answers kept for rating with it: an old answer is never rated under another account.
    writeToken: async (t) => {
      answerLog.clear();
      await writeAccountToken(accountHost(), t);
    },
    clearToken: async () => {
      answerLog.clear();
      await clearAccountToken();
    },
    meetingActive: d.meetingActive,
    onChange: d.onChange,
  });
  onAccountSessionRefused(() => void service.recheckAfterRefusal());
  const link = findHandBackArg(d.rt.argv);
  if (link) void service.acceptLink(link);
  return service;
}
