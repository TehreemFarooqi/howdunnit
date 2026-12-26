import type { VerifyResult } from '../../../shared/types';
import { DEEPGRAM } from '../../../shared/stt-providers';
import type { SttProvider } from './provider';
import { getSecret } from '../config/secrets';
import { verifyByGet } from '../llm/verify-http';
import { openFluxSession } from './flux-session';
import { DEEPGRAM_API } from './hosts';

export const deepgramProvider: SttProvider = {
  id: DEEPGRAM.id,
  name: DEEPGRAM.name,
  displayName: DEEPGRAM.displayName,
  needsApiKey: DEEPGRAM.needsKey,

  async verify(): Promise<VerifyResult> {
    const key = getSecret(DEEPGRAM.id);
    return verifyByGet({
      url: `${DEEPGRAM_API}/v1/auth/token`,
      headers: { Authorization: `Token ${key ?? ''}` },
      hasKey: !!key,
      name: DEEPGRAM.name,
    });
  },

  async keyRefused(): Promise<boolean> {
    const key = getSecret(DEEPGRAM.id);
    if (!key) return false;
    try {
      const res = await fetch(`${DEEPGRAM_API}/v1/auth/token`, { headers: { Authorization: `Token ${key}` } });
      return [401, 402, 403].includes(res.status);
    } catch {
      return false; // not reached: nothing is known about the key
    }
  },

  open(handlers) {
    const key = getSecret(DEEPGRAM.id);
    if (!key) return Promise.reject(new Error('no-key'));
    return openFluxSession(key, handlers);
  },

  openWithGrant(grant, handlers) {
    return openFluxSession({ scheme: 'bearer', secret: grant.token }, handlers, undefined, grant.tag);
  },
};
