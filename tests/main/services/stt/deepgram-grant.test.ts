import { afterEach, describe, expect, it, vi } from 'vitest';
import { FakeWs } from '../../../helpers/fake-ws';

vi.mock('electron', () => ({ app: { getPath: () => '', isPackaged: false }, safeStorage: {} }));
const getSecret = vi.hoisted(() => vi.fn(() => 'own-key-should-not-be-read'));
vi.mock('../../../../src/main/services/config/secrets', () => ({ getSecret }));

import { deepgramProvider } from '../../../../src/main/services/stt/deepgram';

const PASS = 'account-pass-'.padEnd(40, 'p');
afterEach(() => vi.unstubAllGlobals());

describe('the Deepgram provider with a pass', () => {
  it('opens Flux with the pass as bearer and the tag, and never reads a stored key', async () => {
    vi.stubGlobal('WebSocket', FakeWs);
    FakeWs.instances.length = 0;
    const opening = deepgramProvider.openWithGrant!(
      { token: PASS, tag: 'tag1' },
      { onTurn: vi.fn(), onClose: vi.fn() },
    );
    const ws = FakeWs.instances.at(-1)!;
    ws.accept();
    const session = await opening;
    expect(ws.protocols).toEqual(['bearer', PASS]);
    expect(new URL(ws.url).searchParams.get('tag')).toBe('tag1');
    expect(getSecret).not.toHaveBeenCalled();
    session.close();
  });
});
