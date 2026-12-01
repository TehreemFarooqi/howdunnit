// Proves the one thing unit tests cannot: the built, sandboxed meeting bar (it exists only in a meeting) can load the PCM worklet from its own bundle
// under the page's strict CSP, run it, and get its ready message back. It needs an AudioContext, not a sound device.
import { expect, test } from '@playwright/test';
import { readdirSync } from 'node:fs';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { AUDIO_FRAME_BYTES } from '../../src/shared/audio';
import { appRoot, bootMeetingApp, built, startMeeting } from './helpers';

test.describe('audio worklet', () => {
  // On CI a missing build is a broken pipeline, not something to skip.
  test.skip(!built && !process.env.CI, 'run `npm run build` first');
  test.beforeAll(() => {
    if (!built && process.env.CI) throw new Error('out/main/index.js is missing: run `npm run build` before test:e2e');
  });

  test('the built bar loads the PCM worklet under its CSP and the worklet answers', async () => {
    const assets = join(appRoot, 'out', 'renderer', 'assets');
    const file = readdirSync(assets).find((f) => /^pcm-worklet.*\.js$/.test(f));
    expect(file, 'the build must emit the worklet as its own asset').toBeTruthy();
    const url = pathToFileURL(join(assets, file ?? '')).href;

    test.setTimeout(120_000);
    const { app, main, cleanup } = await bootMeetingApp('silent', 'howdunnit-worklet-');
    try {
      const overlay = await startMeeting(app, main);
      const result = await overlay.evaluate(async (workletUrl) => {
        const ctx = new AudioContext({ sampleRate: 16_000 });
        try {
          await ctx.audioWorklet.addModule(workletUrl);
          const node = new AudioWorkletNode(ctx, 'howdunnit-pcm');
          const first = await new Promise<unknown>((resolve) => {
            node.port.onmessage = (e) => resolve(e.data);
            setTimeout(() => resolve('timeout'), 5000);
          });
          // Then a tone through the node: process -> framer -> transfer has to deliver a whole 80 ms frame.
          const frame = await new Promise<number | string>((resolve) => {
            node.port.onmessage = (e) => {
              if (e.data instanceof ArrayBuffer) resolve(e.data.byteLength);
            };
            const osc = ctx.createOscillator();
            const level = ctx.createGain();
            level.gain.value = 0.5;
            osc.connect(level);
            level.connect(node);
            const mute = ctx.createGain();
            mute.gain.value = 0;
            node.connect(mute);
            mute.connect(ctx.destination);
            osc.start();
            setTimeout(() => resolve('timeout'), 5000);
          });
          return { ok: true, first, frame, sampleRate: ctx.sampleRate };
        } catch (e) {
          return { ok: false, error: String(e) };
        } finally {
          await ctx.close();
        }
      }, url);
      // The context honours the 16 kHz request, so Chromium does the resampling and the framer needs none.
      expect(result).toMatchObject({
        ok: true,
        first: { type: 'ready' },
        frame: AUDIO_FRAME_BYTES,
        sampleRate: 16_000,
      });
    } finally {
      await app.close();
      cleanup();
    }
  });
});
