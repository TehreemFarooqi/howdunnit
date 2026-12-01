import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { icoFromPngs } from '../../scripts/build-icon.mjs';
import { ROOT } from '../helpers/paths';

const SIG = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);

function entries(ico: Buffer) {
  const count = ico.readUInt16LE(4);
  return Array.from({ length: count }, (_, i) => {
    const o = 6 + i * 16;
    return {
      w: ico[o],
      h: ico[o + 1],
      planes: ico.readUInt16LE(o + 4),
      bits: ico.readUInt16LE(o + 6),
      size: ico.readUInt32LE(o + 8),
      offset: ico.readUInt32LE(o + 12),
    };
  });
}

describe('icoFromPngs', () => {
  it('writes the header, directory and data', () => {
    const a = Buffer.concat([SIG, Buffer.from([1, 2, 3])]);
    const b = Buffer.concat([SIG, Buffer.from([4, 5])]);
    const ico = icoFromPngs([
      { size: 256, data: a },
      { size: 16, data: b },
    ]);
    expect([...ico.subarray(0, 4)]).toEqual([0, 0, 1, 0]);
    const e = entries(ico);
    expect(e).toHaveLength(2);
    expect(e[0]).toMatchObject({ w: 0, h: 0, planes: 1, bits: 32, size: a.length, offset: 6 + 32 });
    expect(e[1]).toMatchObject({ w: 16, h: 16, planes: 1, bits: 32, size: b.length, offset: 6 + 32 + a.length });
    expect(ico.subarray(e[1].offset).equals(b)).toBe(true);
  });
});

describe('committed icon files', () => {
  it('build/icon.ico holds four PNG images', () => {
    const ico = readFileSync(join(ROOT, 'build', 'icon.ico'));
    expect([...ico.subarray(0, 4)]).toEqual([0, 0, 1, 0]);
    const e = entries(ico);
    expect(e.map((x) => x.w)).toEqual([0, 48, 32, 16]);
    for (const x of e) expect(ico.subarray(x.offset, x.offset + 8).equals(SIG)).toBe(true);
    expect(e[0].offset).toBe(6 + 16 * e.length);
    for (let i = 0; i < e.length - 1; i++) expect(e[i].offset + e[i].size).toBe(e[i + 1].offset);
    const last = e[e.length - 1];
    expect(last.offset + last.size).toBe(ico.length);
  });

  it('build/icon.png is a 256 by 256 PNG', () => {
    const png = readFileSync(join(ROOT, 'build', 'icon.png'));
    expect(png.subarray(0, 8).equals(SIG)).toBe(true);
    expect(png.readUInt32BE(16)).toBe(256);
    expect(png.readUInt32BE(20)).toBe(256);
  });
});
