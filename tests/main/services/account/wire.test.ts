import { describe, expect, it, vi } from 'vitest';
import { answerLog } from '../../../../src/main/services/feedback/answer-log';

vi.mock('electron', () => ({ app: { isPackaged: true, getPath: () => '' }, safeStorage: {} }));
vi.mock('../../../../src/main/services/account/account-token', () => ({
  readAccountToken: () => 'tok',
  writeAccountToken: vi.fn(async () => undefined),
  clearAccountToken: vi.fn(async () => undefined),
}));
import { wireAccount } from '../../../../src/main/services/account/wire';
import { AccountService } from '../../../../src/main/services/account/account-service';

function deps(flavourOn: boolean, argv: string[] = ['C:\\h.exe']) {
  const app = { setAsDefaultProtocolClient: vi.fn(() => true) };
  const openExternal = vi.fn(async () => undefined);
  const fetch = vi.fn(async () => new Response(null, { status: 401 }));
  return {
    app,
    openExternal,
    fetch,
    d: {
      flavourOn,
      app,
      rt: { isPackaged: true, execPath: 'C:\\h.exe', argv },
      openExternal,
      fetch: fetch as unknown as typeof globalThis.fetch,
      now: () => 1,
      meetingActive: () => false,
      onChange: vi.fn(),
    },
  };
}

describe('wireAccount', () => {
  it('the GitHub flavour registers nothing, builds no service, and ignores a link argument', () => {
    const t = deps(false, ['C:\\h.exe', 'howdunnit://signed-in?code=x&state=y']);
    expect(wireAccount(t.d)).toBeNull();
    expect(t.app.setAsDefaultProtocolClient).not.toHaveBeenCalled();
    expect(t.fetch).not.toHaveBeenCalled();
  });
  it('the Store flavour registers the protocol and returns the service', () => {
    const t = deps(true);
    expect(wireAccount(t.d)).toBeInstanceOf(AccountService);
    expect(t.app.setAsDefaultProtocolClient).toHaveBeenCalledWith('howdunnit');
  });

  it('signing out forgets the answers kept for rating, so an old answer is never rated under another account', async () => {
    const service = wireAccount(deps(true).d)!;
    const id = answerLog.record({ question: 'q', answer: 'a', notFound: false, model: 'm', answeredAt: 1 });
    await service.signOut();
    expect(answerLog.get(id)).toBeUndefined();
  });
});
