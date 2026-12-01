import { readdirSync, readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { PROD_CSP } from '../../src/shared/csp';
import { builtFile } from '../helpers/built';

const RENDERER = join(dirname(dirname(builtFile('main/index.js'))), 'renderer');

const ENTITIES: Record<string, string> = { amp: '&', quot: '"', apos: "'", lt: '<', gt: '>' };

function decode(value: string): string {
  return value.replace(/&(?:#x([0-9a-f]+)|#(\d+)|(\w+));/gi, (whole, hex, dec, name) => {
    if (hex) return String.fromCodePoint(parseInt(hex, 16));
    if (dec) return String.fromCodePoint(parseInt(dec, 10));
    return ENTITIES[name.toLowerCase()] ?? whole;
  });
}

/** The `content` of every Content-Security-Policy meta tag of a page, in any attribute order, entities decoded. */
function policiesOf(html: string): string[] {
  const found: string[] = [];
  for (const tag of html.match(/<meta\b[^>]*>/gi) ?? []) {
    const attrs = new Map<string, string>();
    for (const m of tag.matchAll(/([a-z-]+)\s*=\s*(?:"([^"]*)"|'([^']*)')/gi)) {
      attrs.set(m[1].toLowerCase(), decode(m[2] ?? m[3] ?? ''));
    }
    if (attrs.get('http-equiv')?.toLowerCase() === 'content-security-policy') {
      found.push((attrs.get('content') ?? '').replace(/\s+/g, ' ').trim());
    }
  }
  return found;
}

describe('the built pages', () => {
  it('every page carries the strict content security policy in its meta tag', () => {
    const pages = readdirSync(RENDERER, { withFileTypes: true })
      .filter((d) => d.isDirectory() && readdirSync(join(RENDERER, d.name)).includes('index.html'))
      .map((d) => d.name);
    expect(pages.length, 'the build has pages').toBeGreaterThan(0);
    for (const page of pages) {
      expect(policiesOf(readFileSync(join(RENDERER, page, 'index.html'), 'utf8')), page).toEqual([PROD_CSP]);
    }
  });
});
