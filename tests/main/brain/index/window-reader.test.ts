import { tempDir } from '../../../helpers/temp';
import fsp from 'node:fs/promises';
import type { FileHandle } from 'node:fs/promises';
import { rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { redactTexts } from '../../../../src/main/brain/index/redact';
import { readWindows, WindowStop, type Window } from '../../../../src/main/brain/index/window-reader';
import { SECRET_SHAPES } from '../../../helpers/secret-shapes';

// Credential-shaped values are built from pieces; none is written as one literal.
const pkHeader = ['-----BEGIN RSA ', 'PRIVATE KEY-----'].join('');
const pkEnd = ['-----END RSA ', 'PRIVATE KEY-----'].join('');
const pkBody = [
  ['MIIEowIBAAKCAQEA', '7vQ2xK9mPzL4nR8t', 'YwH3jC6bF1dS5gA0', 'eU9iO2lZ7kXq4VcN'],
  ['bM8pT3rJ6yD1wG5h', 'Fa9sE2uK7nQ4zL0x', 'CvB3mR8tYj6HdP1o', 'Ig5AeW2kU9fS7lZq'],
  ['XnV4cM0bT8rJ3yDw', 'G6hFa1sE5uK9nQ2z', 'L7xCvB4mR0tYj8Hd', 'P3oIg6AeW1kU5fS9'],
].map((p) => p.join(''));
const redact = async (t: string): Promise<string> => (await redactTexts([t]))[0];

const dirs: string[] = [];
const tmp = (): string => {
  const d = tempDir('win-');
  dirs.push(d);
  return d;
};
afterEach(() => {
  vi.restoreAllMocks();
  for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true });
});

const O = { windowBytes: 4096, overlapBytes: 512, redact };
async function collect(abs: string, o: Parameters<typeof readWindows>[1] = O): Promise<Window[]> {
  const out: Window[] = [];
  for await (const w of readWindows(abs, o)) out.push(w);
  return out;
}
const flat = (ws: Window[]): string[] => ws.flatMap((w) => w.lines);

describe('redact keeps the line count', () => {
  it('for every secret shape and a multi-line private key', async () => {
    const texts = [
      ...Object.values(SECRET_SHAPES).map((s) => `a\nconst x = "${s}";\nb\n`),
      `a\n${pkHeader}\n${pkBody.join('\n')}\n${pkEnd}\nb\n`,
      `a\n${pkHeader}\n${pkBody.join('\n')}\nb\n`,
    ];
    for (const t of texts) expect((await redact(t)).split('\n').length).toBe(t.split('\n').length);
  });
});

describe('readWindows', () => {
  const filler = (i: number): string => `// filler line ${i} ${'x'.repeat(i % 37)}`;

  it('leaves no secret value in any window, wherever it falls, and keeps line numbers', async () => {
    for (const [name, secret] of Object.entries(SECRET_SHAPES)) {
      for (const pad of [0, 13, 41]) {
        const src: string[] = [];
        const secretAt = new Set<number>();
        for (let i = 0; src.join('\n').length < 16 * 1024; i++) {
          if (i % 5 === 3) {
            secretAt.add(i);
            src.push(`${' '.repeat(pad)}const v${i} = "${secret}";`);
          } else src.push(filler(i));
        }
        const abs = join(tmp(), 'big.ts');
        writeFileSync(abs, `${src.join('\n')}\n`);
        const ws = await collect(abs);
        const lines = flat(ws);
        expect(ws.length, name).toBeGreaterThan(3); // 16 KiB in 4 KiB windows: at least three cuts
        expect(lines.length, name).toBe(src.length);
        expect(lines.join('\n').includes(secret.slice(-20)), `${name} pad ${pad}`).toBe(false);
        let next = 1;
        for (const w of ws) {
          expect(w.firstLine).toBe(next);
          next += w.lines.length;
        }
        src.forEach((l, i) => {
          if (!secretAt.has(i)) expect(lines[i]).toBe(l);
        });
      }
    }
  });

  it('redacts a multi-line private key that crosses window boundaries, and keeps line numbers', async () => {
    for (const lead of [1, 40, 77, 101, 150]) {
      const src = [
        ...Array.from({ length: lead }, (_, i) => filler(i)),
        pkHeader,
        ...pkBody,
        pkEnd,
        ...Array.from({ length: 300 }, (_, i) => filler(i + 1000)),
      ];
      const abs = join(tmp(), 'k.ts');
      writeFileSync(abs, `${src.join('\n')}\n`);
      const lines = flat(await collect(abs));
      expect(lines.length).toBe(src.length);
      for (const b of pkBody) expect(lines.join('\n').includes(b.slice(8, 40))).toBe(false);
      expect(lines[lead + 5]).toBe(src[lead + 5]);
    }
  });

  it('throws secret-unclosed for a private key with no END, yielding nothing from that window on', async () => {
    const src = [
      ...Array.from({ length: 400 }, (_, i) => filler(i)),
      pkHeader,
      ...pkBody,
      ...Array.from({ length: 600 }, (_, i) => filler(i)),
    ];
    const abs = join(tmp(), 'u.ts');
    writeFileSync(abs, `${src.join('\n')}\n`);
    const got: Window[] = [];
    let err: unknown;
    try {
      for await (const w of readWindows(abs, O)) got.push(w);
    } catch (e) {
      err = e;
    }
    expect(err).toBeInstanceOf(WindowStop);
    expect((err as WindowStop).reason).toBe('secret-unclosed');
    const begin = 400 + 1; // 1-based line of the BEGIN marker
    expect(got.length).toBeGreaterThan(0);
    expect(got.every((w) => w.firstLine + w.lines.length - 1 < begin)).toBe(true);
    expect(flat(got).join('\n')).not.toContain(pkBody[0].slice(8, 40));
  });

  it('throws too-many-lines past maxLines', async () => {
    const abs = join(tmp(), 'm.ts');
    writeFileSync(abs, `${Array.from({ length: 1500 }, (_, i) => `const a${i} = ${i};`).join('\n')}\n`);
    await expect(collect(abs, { ...O, maxLines: 1000 })).rejects.toMatchObject({ reason: 'too-many-lines' });
  });

  it('never reads a whole file and keeps every window within windowBytes + overlapBytes', async () => {
    const probe = await fsp.open(process.execPath, 'r');
    const handle = Object.getPrototypeOf(probe) as FileHandle;
    await probe.close();
    const spy = vi.spyOn(handle, 'readFile');
    const spyMod = vi.spyOn(fsp, 'readFile');
    const abs = join(tmp(), 's.ts');
    writeFileSync(abs, `${Array.from({ length: 3000 }, (_, i) => filler(i)).join('\n')}\n`);
    const ws = await collect(abs);
    expect(spy).not.toHaveBeenCalled();
    expect(spyMod).not.toHaveBeenCalled();
    for (const w of ws)
      expect(Buffer.byteLength(w.lines.join('\n'))).toBeLessThanOrEqual(O.windowBytes + O.overlapBytes);
    expect(flat(ws).length).toBe(3000);
  });

  it('replaces a line longer than a window with a marker and keeps the count', async () => {
    const abs = join(tmp(), 'l.ts');
    writeFileSync(abs, `a\n${'y'.repeat(10_000)}\nb\r\nc`);
    const lines = flat(await collect(abs));
    expect(lines.length).toBe(4);
    expect(lines[0]).toBe('a');
    expect(lines[1].length).toBeLessThan(100);
    expect(lines.slice(2)).toEqual(['b', 'c']);
  });

  const b64 = (n: number, len = 64): string => {
    const A = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/';
    let out = '';
    for (let k = 0; k < len; k++) out += A[(n * 31 + k * 17 + ((n * k) % 7)) % 64];
    return out;
  };
  // The first window ends at windowBytes and the next one windowBytes - overlapBytes later. A block of up to about 2 KB that starts
  // anywhere from 2400 bytes before a cut to 200 bytes after it lies wholly before the cut, across it, in the held-back overlap, or
  // wholly after it. Each line of the filler that starts the file is one position in that range; every second line is used at the first cut and every fourth at the second.
  const cuts = [O.windowBytes, 2 * O.windowBytes - O.overlapBytes];
  const sweepLeads = (): number[] => {
    const leads: number[] = [];
    let bytes = 0;
    for (let lead = 0; bytes < cuts[1] + 200; lead++) {
      const first = bytes >= cuts[0] - 2400 && bytes <= cuts[0] + 200 && lead % 2 === 0;
      const second = bytes >= cuts[1] - 2400 && bytes <= cuts[1] + 200 && lead % 4 === 0;
      if (first || second) leads.push(lead);
      bytes += Buffer.byteLength(filler(lead)) + 1;
    }
    return leads;
  };
  const sweep = async (make: (lead: number) => { src: string[]; secrets: string[] }): Promise<number[]> => {
    const leaked: number[] = [];
    for (const lead of sweepLeads()) {
      const { src, secrets } = make(lead);
      const abs = join(tmp(), 'sw.ts');
      writeFileSync(abs, `${src.join('\n')}\n`);
      const out = flat(await collect(abs)).join('\n');
      if (secrets.some((x) => out.includes(x))) leaked.push(lead);
      performance.clearMarks(); // secretlint leaves a mark per call; between files none is in use
    }
    return leaked;
  };
  const fill = (n: number, from = 0): string[] => Array.from({ length: n }, (_, i) => filler(i + from));

  it('leaks no line of a 25-line private key at any position against the window boundaries', async () => {
    const body = Array.from({ length: 25 }, (_, i) => b64(i));
    expect(
      await sweep((lead) => ({
        src: [...fill(lead), pkHeader, ...body, pkEnd, ...fill(60, 900)],
        secrets: body.map((l) => l.slice(8, 40)),
      })),
    ).toEqual([]);
  });

  it('leaks no line of a bare run of base64 lines (no BEGIN) at any position against the window boundaries', async () => {
    for (const n of [3, 25]) {
      const body = Array.from({ length: n }, (_, i) => b64(i + 5));
      expect(
        await sweep((lead) => ({
          src: [...fill(lead), ...body, ...fill(60, 900)],
          secrets: body.map((l) => l.slice(8, 40)),
        })),
        `${n} lines`,
      ).toEqual([]);
    }
  });

  it('leaks no line of a key whose body ends in a short final line, wherever the overlap cut falls', async () => {
    const body = [...Array.from({ length: 24 }, (_, i) => b64(i + 40)), 'Ab3dEf9gHi=='];
    expect(
      await sweep((lead) => ({
        src: [...fill(lead), pkHeader, ...body, pkEnd, ...fill(60, 900)],
        secrets: body.map((l) => l.slice(0, 10)),
      })),
    ).toEqual([]);
  });
});
