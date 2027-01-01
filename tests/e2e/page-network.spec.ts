// A page has no network: a peer connection reaches no listener on this computer and looks no server's name up, and a file
// address that names a host is cancelled. The same script in a window of another session does reach the listeners, so that their silence means something.
import { expect, test, type Page } from '@playwright/test';
import { createSocket } from 'node:dgram';
import { createServer, type AddressInfo } from 'node:net';
import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { appRoot, bootMeetingApp, built, launchApp, mainPage, removeTempDir, startMeeting } from './helpers';
import { tempDir } from '../helpers/temp';

/** UDP and TCP listeners on this computer that count what arrives. */
async function listeners() {
  const heard = { udp: 0, tcp: 0 };
  const udp = createSocket('udp4');
  udp.on('message', () => heard.udp++);
  await new Promise<void>((done) => udp.bind(0, '127.0.0.1', done));
  const tcp = createServer((socket) => {
    heard.tcp++;
    socket.destroy();
  });
  await new Promise<void>((done) => tcp.listen(0, '127.0.0.1', done));
  return {
    heard,
    udpPort: udp.address().port,
    tcpPort: (tcp.address() as AddressInfo).port,
    close: () => {
      udp.close();
      tcp.close();
    },
  };
}

/**
 * Sent as source text into a page: a peer connection that names the listeners as its STUN and TURN servers, and then as the
 * other side's own addresses.
 */
const reach = (udpPort: number, tcpPort: number, named?: string): string => `(async () => {
  const pc = new RTCPeerConnection({ iceServers: [
    ${named ? `{ urls: 'turn:${named}:3478?transport=tcp', username: 'u', credential: 'p' },` : ''}
    { urls: 'stun:127.0.0.1:${udpPort}' },
    { urls: 'turn:127.0.0.1:${tcpPort}?transport=tcp', username: 'u', credential: 'p' },
  ] });
  pc.createDataChannel('d');
  await pc.setLocalDescription(await pc.createOffer());
  const answer = [
    'v=0', 'o=- 1 2 IN IP4 127.0.0.1', 's=-', 't=0 0', 'a=group:BUNDLE 0',
    'm=application 9 UDP/DTLS/SCTP webrtc-datachannel', 'c=IN IP4 0.0.0.0',
    'a=ice-ufrag:abcd', 'a=ice-pwd:abcdefghijklmnopqrstuvwx',
    'a=fingerprint:sha-256 ' + Array(32).fill('AA').join(':'),
    'a=setup:active', 'a=mid:0', 'a=sctp-port:5000',
    'a=candidate:1 1 udp 2130706431 127.0.0.1 ${udpPort} typ host',
    'a=candidate:2 1 tcp 1671430143 127.0.0.1 ${tcpPort} typ host tcptype passive',
    '',
  ].join('\\r\\n');
  await pc.setRemoteDescription({ type: 'answer', sdp: answer });
  await new Promise((done) => setTimeout(done, 6000));
  pc.close();
})()`;

/** Loads an image and says whether it did. */
const load = (page: Page, src: string): Promise<boolean> =>
  page.evaluate(
    (address) =>
      new Promise<boolean>((done) => {
        const img = new Image();
        img.onload = () => done(true);
        img.onerror = () => done(false);
        img.src = address;
      }),
    src,
  );

test.describe('the network of a page', () => {
  test.skip(!built && !process.env.CI, 'run `npm run build` first');

  test('a peer connection and a file address with a host reach nothing', async () => {
    const userData = tempDir('howdunnit-e2e-network-');
    // The switch lets a peer connection use this computer's own address, where the listeners are.
    const log = join(userData, 'net-log.json');
    const named = 'howdunnit-lookup.example.com';
    const app = await launchApp(userData, {}, appRoot, ['--allow-loopback-in-peer-connection', `--log-net-log=${log}`]);
    let closed = false;
    const ears = await listeners();
    try {
      const main = await mainPage(app);
      await app.evaluate(({ session }) => {
        const failed: string[] = [];
        (globalThis as unknown as { failed: string[] }).failed = failed;
        session.defaultSession.webRequest.onErrorOccurred((d) => void failed.push(`${d.error} ${d.url}`));
      });
      await main.evaluate(reach(ears.udpPort, ears.tcpPort, named));
      expect(ears.heard).toEqual({ udp: 0, tcp: 0 });

      const away = ['file://127.0.0.1/share/x.png', 'file://howdunnit.invalid/share/x.png'];
      for (const src of away) expect(await load(main, src)).toBe(false);
      const failed = await app.evaluate(() => (globalThis as unknown as { failed: string[] }).failed);
      for (const src of away) expect(failed).toContain(`net::ERR_BLOCKED_BY_CLIENT ${src}`);

      // The control: the same script in a window of a session of its own.
      await app.evaluate(
        async ({ BrowserWindow }, script) => {
          const w = new BrowserWindow({ show: false, webPreferences: { partition: 'control', sandbox: true } });
          await w.loadURL('data:text/html,control');
          await w.webContents.executeJavaScript(script);
          w.destroy();
        },
        reach(ears.udpPort, ears.tcpPort),
      );
      expect(ears.heard.udp).toBeGreaterThan(0);
      expect(ears.heard.tcp).toBeGreaterThan(0);

      // Chromium's own record of what it did, whole once the app has ended: no name was handed to a resolver.
      await app.close();
      closed = true;
      const record = readFileSync(log, 'utf8');
      expect(record).toContain(`127.0.0.1:${ears.tcpPort}`);
      expect(record).not.toContain(`"qname":"${named}"`);
      expect(record).not.toContain(`"hostname":"${named}.`);
    } finally {
      ears.close();
      if (!closed) await app.close();
      removeTempDir(userData);
    }
  });

  test('every page still gets its own files: the main window, the meeting bar, fonts and the audio worklet', async () => {
    test.setTimeout(120_000);
    const { app, main, cleanup } = await bootMeetingApp('silent', 'howdunnit-e2e-ownfiles-');
    try {
      await app.evaluate(({ session }) => {
        const cancelled: string[] = [];
        (globalThis as unknown as { cancelled: string[] }).cancelled = cancelled;
        session.defaultSession.webRequest.onErrorOccurred((d) => {
          if (d.error === 'net::ERR_BLOCKED_BY_CLIENT') cancelled.push(d.url);
        });
      });
      await main.reload();
      const bar = await startMeeting(app, main);
      for (const page of [main, bar]) {
        const fonts = await page.evaluate(async () => {
          await Promise.all([...document.fonts].map((f) => f.load().catch(() => undefined)));
          return [...document.fonts].map((f) => f.status);
        });
        expect(fonts.length).toBeGreaterThan(0);
        expect(fonts.filter((s) => s !== 'loaded')).toEqual([]);
      }
      const assets = join(appRoot, 'out', 'renderer', 'assets');
      const font = readdirSync(assets).find((f) => f.endsWith('.ttf'))!;
      const fetched = await main.evaluate(
        (src) =>
          new FontFace('probe', `url(${src})`).load().then(
            () => true,
            () => false,
          ),
        pathToFileURL(join(assets, font)).href,
      );
      expect(fetched).toBe(true);
      const worklet = readdirSync(assets).find((f) => f.startsWith('pcm-worklet-'))!;
      await bar.evaluate(
        (src) => new AudioContext().audioWorklet.addModule(src),
        pathToFileURL(join(assets, worklet)).href,
      );
      expect(await app.evaluate(() => (globalThis as unknown as { cancelled: string[] }).cancelled)).toEqual([]);
    } finally {
      await app.close();
      cleanup();
    }
  });
});
