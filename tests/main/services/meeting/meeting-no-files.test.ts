import { tempDir } from '../../../helpers/temp';
import { readdirSync, statSync } from 'node:fs';
import { join, relative } from 'node:path';
import { describe, expect, it, vi } from 'vitest';
import { createFakeStt, fakeSttProvider, FAKE_STT_MIC_SCRIPT, FAKE_STT_SCRIPT } from '../../../e2e/app/fake-stt';
import type { SttProvider } from '../../../../src/main/services/stt/provider';
import { note, setup } from '../../../helpers/meeting-service';

const snapshot = (dir: string): string[] => {
  const walk = (d: string): string[] =>
    readdirSync(d).flatMap((n) => {
      const p = join(d, n);
      return statSync(p).isDirectory() ? walk(p) : [`${relative(dir, p)}:${statSync(p).size}`];
    });
  return walk(dir).sort();
};

describe('a meeting keeps what it hears in memory (T1, T10)', () => {
  it('a whole meeting leaves an empty temp folder empty, and logs no word of the speech it heard', async () => {
    const work = tempDir('howdunnit-nofile-');
    const before = snapshot(work);
    vi.stubEnv('TMP', work); // anything the meeting wrote to the temp folder would land here, away from other test files
    vi.stubEnv('TEMP', work);
    const spies = (['log', 'info', 'warn', 'error', 'debug'] as const).map((level) =>
      vi.spyOn(console, level).mockImplementation(() => {}),
    );
    try {
      let opened = 0;
      const micProvider: SttProvider = {
        ...fakeSttProvider,
        open: async (h) => (opened++ === 0 ? fakeSttProvider.open(h) : createFakeStt(h, FAKE_STT_MIC_SCRIPT)),
      };
      const { svc } = setup({
        overlayId: () => 1,
        // Speech service sessions: the first is PC audio (the default script), the second the microphone with other words, so
        // it is not an echo.
        sttProvider: () => micProvider,
        takeAgreement: () => note({ microphone: true }),
        captureSource: () => 'synthetic',
        now: () => 0,
      });
      await svc.start(1);
      const loud = new Int16Array(1280).fill(20000).buffer as ArrayBuffer;
      for (let i = 0; i < 24; i++) {
        svc.acceptAudio(1, loud, 'others');
        svc.acceptAudio(1, loud, 'you');
      }
      const heard = svc.askInput()!.heard;
      expect(heard.some((h) => h.startsWith('Others: '))).toBe(true);
      expect(heard.some((h) => h.startsWith('You: '))).toBe(true);
      expect(svc.askInput()).not.toBeNull();
      svc.stop();
      expect(snapshot(work)).toEqual(before);

      // No word of what was said reached a log line, whatever level it was logged at.
      const logged = spies
        .flatMap((spy) => spy.mock.calls.map((args) => JSON.stringify(args)))
        .join('\n')
        .toLowerCase();
      const words = [...FAKE_STT_SCRIPT, ...FAKE_STT_MIC_SCRIPT]
        .flatMap((line) => line.toLowerCase().split(/\W+/))
        .filter((w) => w.length >= 5);
      expect(words.length).toBeGreaterThan(5);
      for (const word of new Set(words)) expect(logged, word).not.toContain(word);
    } finally {
      spies.forEach((spy) => spy.mockRestore());
      vi.unstubAllEnvs();
    }
  });
});
