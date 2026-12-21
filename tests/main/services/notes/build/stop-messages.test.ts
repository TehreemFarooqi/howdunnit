import { describe, expect, it, vi } from 'vitest';

vi.mock('electron', () => ({ app: { getPath: () => '' }, safeStorage: {} }));

import {
  ACCOUNT_SIGN_IN_CHANGED,
  STOP_MESSAGES,
  stopMessage,
} from '../../../../../src/main/services/notes/build/messages';

describe('the sentence of a build that stopped because its key or sign-in changed', () => {
  it('through the Howdunnit account it names the sign-in, never a key', () => {
    const text = stopMessage('key', 'howdunnit');
    expect(text).toBe(ACCOUNT_SIGN_IN_CHANGED);
    expect(text).not.toMatch(/key/i);
  });

  it('through any other provider it names the key, as before', () => {
    for (const id of ['anthropic', 'openai', 'gemini', 'ollama', 'openai-compatible']) {
      expect(stopMessage('key', id)).toBe(STOP_MESSAGES.key);
    }
  });

  it('every other reason says the same through any provider', () => {
    expect(stopMessage('meeting', 'howdunnit')).toBe(STOP_MESSAGES.meeting);
    expect(stopMessage('consent', 'anthropic')).toBe(STOP_MESSAGES.consent);
  });
});
