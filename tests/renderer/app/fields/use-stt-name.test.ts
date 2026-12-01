import { afterEach, describe, expect, it, vi } from 'vitest';

// The hook runs outside React here: its effect runs at once and its state is the first value, so the test sees what it does with
// main's answer, or with main's failure to answer.
const h = vi.hoisted(() => ({ setNames: vi.fn() }));
vi.mock('react', () => ({
  useState: <T>(init: T) => [init, h.setNames],
  useEffect: (fn: () => void) => {
    fn();
  },
}));

import { sttNameFor, useSttName } from '../../../../src/renderer/app/fields/use-stt-name';
import { STT_SPECS } from '../../../../src/shared/stt-providers';

afterEach(() => {
  vi.unstubAllGlobals();
  h.setNames.mockReset();
});

describe('useSttName', () => {
  it('when main cannot list the providers, keeps the shipped name and leaves no unhandled rejection', async () => {
    vi.stubGlobal('window', {
      howdunnit: { providersList: () => Promise.reject(new Error('main is gone')) },
    });
    const unhandled = vi.fn();
    process.on('unhandledRejection', unhandled);
    try {
      expect(useSttName('deepgram')).toBe('Deepgram');
      await new Promise((r) => setTimeout(r, 20));
      expect(unhandled).not.toHaveBeenCalled();
      expect(h.setNames).not.toHaveBeenCalled();
    } finally {
      process.off('unhandledRejection', unhandled);
    }
  });

  it("before main answers, names the provider by its own id from the specs, never another provider's", () => {
    for (const spec of STT_SPECS) expect(sttNameFor(spec.id, {})).toBe(spec.name);
    expect(sttNameFor('other-stt', {})).toBe('other-stt');
    expect(sttNameFor('other-stt', { 'other-stt': 'Other STT' })).toBe('Other STT');
    expect(sttNameFor('deepgram', { 'other-stt': 'Other STT' })).toBe('Deepgram');
  });

  it('takes the names main gives', async () => {
    vi.stubGlobal('window', {
      howdunnit: {
        providersList: async () => ({
          llm: [],
          stt: [{ id: 'deepgram', name: 'Deepgram', displayName: 'Deepgram (Flux)' }],
        }),
      },
    });
    useSttName('deepgram');
    await new Promise((r) => setTimeout(r, 0));
    expect(h.setNames).toHaveBeenCalledWith({ deepgram: 'Deepgram' });
  });
});
