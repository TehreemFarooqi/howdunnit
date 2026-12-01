import { tempDir } from '../helpers/temp';
import { execFile } from 'node:child_process';
import { cpSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { promisify } from 'node:util';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { FONTS_DIR, generateNotices, LINGUIST_SOURCE, SHIPPED_FONTS, SHIPPED_MODELS } from '../../scripts/notices.mjs';
import { ROOT, fromRoot } from '../helpers/paths';

// Starting npm alone takes about 3 s on a Windows machine, and more when the suite runs in parallel: the cases that run it get this, the others keep the default.
const NPM_TIMEOUT = 30_000;
const execFileAsync = promisify(execFile);
const script = fromRoot('scripts/notices.mjs');
const fallbackFile = fromRoot('scripts/notice-fallbacks.json');
const linguist = LINGUIST_SOURCE;

let root: string;

function pkg(
  dir: string,
  name: string,
  version: string,
  license: string,
  deps: Record<string, string> = {},
  files: Record<string, string> = {},
): void {
  const d = join(dir, 'node_modules', name);
  rmSync(d, { recursive: true, force: true });
  mkdirSync(d, { recursive: true });
  writeFileSync(join(d, 'package.json'), JSON.stringify({ name, version, license, dependencies: deps }));
  for (const [f, text] of Object.entries(files)) writeFileSync(join(d, f), text);
}

beforeEach(() => {
  root = tempDir('notices-');
  writeFileSync(
    join(root, 'package.json'),
    JSON.stringify({
      name: 'app',
      version: '1.0.0',
      dependencies: { alpha: '1.0.0', '@scope/beta': '2.0.0' },
      devDependencies: { devonly: '1.0.0' },
    }),
  );
  pkg(root, 'alpha', '1.0.0', 'MIT', { gamma: '3.0.0' }, { LICENSE: 'ALPHA LICENCE TEXT' });
  pkg(root, '@scope/beta', '2.0.0', 'ISC', { gamma: '3.0.0' }, { 'LICENSE.md': 'BETA LICENCE TEXT' });
  pkg(root, 'gamma', '3.0.0', 'Unlicense', {}, { UNLICENSE: 'GAMMA PUBLIC DOMAIN', COPYING: 'GAMMA COPYING' });
  pkg(root, 'devonly', '1.0.0', 'MIT', {}, {}); // no licence text, but dev only: must not matter
});

afterEach(() => rmSync(root, { recursive: true, force: true }));

// What `npm ls` finds in the fixture tree. Starting npm is the slow part of a case, so only the cases that test that step (and the real repository) run it.
const pkgs = (): Map<string, string> =>
  new Map([
    ['alpha@1.0.0', join(root, 'node_modules', 'alpha')],
    ['@scope/beta@2.0.0', join(root, 'node_modules', '@scope', 'beta')],
    ['gamma@3.0.0', join(root, 'node_modules', 'gamma')],
  ]);

describe('generateNotices', () => {
  it(
    'lists every production dependency with its licence and text, sorted, deduplicated, without dev packages',
    () => {
      const text = generateNotices({ root, linguistSource: linguist });
      expect(text).toContain('@scope/beta@2.0.0');
      expect(text).toContain('alpha@1.0.0');
      expect(text).toContain('gamma@3.0.0');
      expect(text.match(/gamma@3\.0\.0/g)).toHaveLength(1);
      expect(text).not.toContain('devonly');
      expect(text).toContain('ALPHA LICENCE TEXT');
      expect(text).toContain('BETA LICENCE TEXT');
      expect(text).toContain('GAMMA PUBLIC DOMAIN');
      expect(text).toContain('GAMMA COPYING');
      expect(text).toContain('License: ISC');
      expect(text).toContain('License: Unlicense');
      expect(text.indexOf('@scope/beta@2.0.0')).toBeLessThan(text.indexOf('alpha@1.0.0'));
      expect(text.indexOf('alpha@1.0.0')).toBeLessThan(text.indexOf('gamma@3.0.0'));
    },
    NPM_TIMEOUT,
  );

  it('includes the GitHub Linguist notice read from the source header, and mentions Electron/Chromium', () => {
    const text = generateNotices({ root, packages: pkgs(), linguistSource: linguist });
    expect(text).toContain('Code ported from GitHub Linguist');
    expect(text).toContain('Copyright (c) 2017 GitHub, Inc.');
    expect(text).toContain('THE SOFTWARE IS PROVIDED "AS IS"');
    expect(text).not.toContain('export const');
    expect(text).toContain('LICENSES.chromium.html');
    expect(text).toContain('LICENSE.txt');
  });

  it('lists a shipped model with its name, source, licence and licence text', () => {
    mkdirSync(join(root, 'models', 'm1'), { recursive: true });
    writeFileSync(join(root, 'models', 'm1', 'LICENSE'), 'MODEL LICENCE TEXT');
    const model = {
      name: 'model-one',
      source: 'https://example.com/m1',
      license: 'Apache-2.0',
      dir: join('models', 'm1'),
    };
    const text = generateNotices({ root, packages: pkgs(), linguistSource: linguist, models: [model] });
    expect(text).toContain('model-one');
    expect(text).toContain('Source: https://example.com/m1');
    expect(text).toContain('MODEL LICENCE TEXT');
    expect(generateNotices({ root, packages: pkgs(), linguistSource: linguist })).not.toContain('Models shipped');
    expect(() =>
      generateNotices({ root, packages: pkgs(), linguistSource: linguist, models: [{ ...model, dir: 'models/none' }] }),
    ).toThrow(/model-one/);
  });

  it(
    'the real notices name the shipped embedding model and its Apache-2.0 text',
    () => {
      const text = generateNotices({
        root: ROOT,
        linguistSource: linguist,
        models: SHIPPED_MODELS,
        fallbacks: JSON.parse(readFileSync(fallbackFile, 'utf8')),
      });
      expect(text).toContain('snowflake-arctic-embed-s');
      expect(text).toContain('https://huggingface.co/Snowflake/snowflake-arctic-embed-s');
      expect(text).toContain('Apache License');
      expect(text).toContain('Copyright (c) Microsoft Corporation');
      expect(text).toMatch(/\nonnxruntime-node@1\.30\.0\nLicense: MIT/);
      expect(text).toMatch(/\n@huggingface\/tokenizers@0\.2\.0\nLicense: Apache-2\.0/);
    },
    NPM_TIMEOUT,
  );

  it('lists shipped fonts with family, licence, copyright line and licence text', () => {
    mkdirSync(join(root, 'fonts'), { recursive: true });
    writeFileSync(join(root, 'fonts', 'F-OFL.txt'), 'Copyright 2020 Foo Authors\n\nFONT LICENCE TEXT');
    const font = {
      family: 'Font One',
      file: 'F.ttf',
      license: 'OFL-1.1',
      copyright: 'Copyright 2020 Foo Authors',
      licenseFile: join('fonts', 'F-OFL.txt'),
    };
    const text = generateNotices({ root, packages: pkgs(), linguistSource: linguist, fonts: [font] });
    expect(text).toContain('Fonts shipped with the app');
    expect(text).toContain('Font One');
    expect(text).toContain('License: OFL-1.1');
    expect(text).toContain('FONT LICENCE TEXT');
    expect(generateNotices({ root, packages: pkgs(), linguistSource: linguist })).not.toContain('Fonts shipped');
    expect(() =>
      generateNotices({
        root,
        packages: pkgs(),
        linguistSource: linguist,
        fonts: [{ ...font, licenseFile: 'fonts/none.txt' }],
      }),
    ).toThrow(/Font One/);
  });

  it('stops when the fonts folder holds a font file the shipped list does not name, passes when all are named', () => {
    const fontsDir = join(root, 'fonts');
    mkdirSync(fontsDir, { recursive: true });
    writeFileSync(join(fontsDir, 'F-OFL.txt'), 'Copyright 2020 Foo Authors\n\nFONT LICENCE TEXT');
    writeFileSync(join(fontsDir, 'One.ttf'), 'font');
    const font = {
      family: 'Font One',
      file: 'One.ttf',
      license: 'OFL-1.1',
      copyright: 'Copyright 2020 Foo Authors',
      licenseFile: join('fonts', 'F-OFL.txt'),
    };
    expect(generateNotices({ root, packages: pkgs(), linguistSource: linguist, fonts: [font], fontsDir })).toContain(
      'Font One',
    );
    writeFileSync(join(fontsDir, 'Two.woff2'), 'font');
    expect(() =>
      generateNotices({ root, packages: pkgs(), linguistSource: linguist, fonts: [font], fontsDir }),
    ).toThrow(/Two\.woff2/);
  });

  it('the real fonts folder holds only the shipped fonts', () => {
    const text = generateNotices({
      root: ROOT,
      packages: new Map(),
      linguistSource: linguist,
      fonts: SHIPPED_FONTS,
      fontsDir: fromRoot(FONTS_DIR),
    });
    expect(text).toContain('Permanent Marker');
  });

  it('the real notices name the four shipped typefaces and both font licences', () => {
    const text = generateNotices({
      root: ROOT,
      packages: new Map(),
      linguistSource: linguist,
      models: SHIPPED_MODELS,
      fonts: SHIPPED_FONTS,
      fallbacks: JSON.parse(readFileSync(fallbackFile, 'utf8')),
    });
    expect(text).toContain('Fonts shipped with the app');
    for (const family of ['Bricolage Grotesque', 'Martian Mono', 'Doto', 'Permanent Marker'])
      expect(text).toContain(family);
    expect(text).toContain('SIL Open Font License, Version 1.1');
    expect(text).toContain('Apache License');
    for (const font of SHIPPED_FONTS) {
      expect(font.copyright.length).toBeGreaterThan(0);
      expect(text).toContain(font.copyright);
      const licence = readFileSync(fromRoot(font.licenseFile), 'utf8');
      if (/SIL OPEN FONT LICENSE/i.test(licence)) {
        expect(font.copyright, font.family).toBe(licence.split(/\r?\n/)[0].trim());
      }
    }
  });

  it('throws naming the package when a production dependency has no licence text', () => {
    pkg(root, 'gamma', '3.0.0', 'MIT', {}, {});
    expect(() => generateNotices({ root, packages: pkgs(), linguistSource: linguist })).toThrow(/gamma@3\.0\.0/);
  });

  it('fallback renders the MIT text with the author as copyright holder', () => {
    pkg(root, 'gamma', '3.0.0', 'MIT', {}, {});
    const manifest = join(root, 'node_modules', 'gamma', 'package.json');
    writeFileSync(
      manifest,
      JSON.stringify({
        name: 'gamma',
        version: '3.0.0',
        license: 'MIT',
        author: 'Jane Doe <jane@example.com> (https://example.com)',
      }),
    );
    const text = generateNotices({
      root,
      packages: pkgs(),
      linguistSource: linguist,
      fallbacks: [{ name: 'gamma', version: '3.0.0', license: 'MIT' }],
    });
    expect(text).toContain('Permission is hereby granted');
    expect(text).toContain('Copyright (c) Jane Doe');
    expect(text).not.toContain('jane@example.com');
    expect(() =>
      generateNotices({
        root,
        packages: pkgs(),
        linguistSource: linguist,
        fallbacks: [{ name: 'gamma', version: '3.0.1', license: 'MIT' }],
      }),
    ).toThrow(/gamma@3.0.0/);
  });

  it('fallback renders Apache-2.0 and points to the repository when no holder is declared', () => {
    pkg(root, 'gamma', '3.0.0', 'Apache-2.0', {}, {});
    writeFileSync(
      join(root, 'node_modules', 'gamma', 'package.json'),
      JSON.stringify({
        name: 'gamma',
        version: '3.0.0',
        license: 'Apache-2.0',
        repository: { url: 'git+https://github.com/x/gamma.git' },
      }),
    );
    const text = generateNotices({
      root,
      packages: pkgs(),
      linguistSource: linguist,
      fallbacks: [{ name: 'gamma', version: '3.0.0', license: 'Apache-2.0' }],
    });
    expect(text).toContain('Apache License');
    expect(text).toContain('Version 2.0, January 2004');
    expect(text).toContain('Copyright holder not declared by the package; see https://github.com/x/gamma');
  });

  it('fallback with an unknown SPDX id throws', () => {
    pkg(root, 'gamma', '3.0.0', 'BSD-3-Clause', {}, {});
    expect(() =>
      generateNotices({
        root,
        packages: pkgs(),
        linguistSource: linguist,
        fallbacks: [{ name: 'gamma', version: '3.0.0', license: 'BSD-3-Clause' }],
      }),
    ).toThrow(/BSD-3-Clause/);
  });

  it('a NOTICE-only package has no licence text, and NOTICE is appended when a licence file exists', () => {
    pkg(root, 'gamma', '3.0.0', 'Apache-2.0', {}, { NOTICE: 'GAMMA NOTICE' });
    expect(() => generateNotices({ root, packages: pkgs(), linguistSource: linguist })).toThrow(/gamma@3.0.0/);
    pkg(root, 'gamma', '3.0.0', 'Apache-2.0', {}, { NOTICE: 'GAMMA NOTICE', LICENSE: 'GAMMA LIC' });
    const text = generateNotices({ root, packages: pkgs(), linguistSource: linguist });
    expect(text).toContain('GAMMA LIC');
    expect(text).toContain('GAMMA NOTICE');
  });

  it('keeps npm stderr in the error when npm ls prints nothing', () => {
    expect(() => generateNotices({ root: join(root, 'missing-folder'), linguistSource: linguist })).toThrow(
      /npm ls produced no output: \S/,
    );
  });

  it('is deterministic', () => {
    expect(generateNotices({ root, packages: pkgs(), linguistSource: linguist })).toBe(
      generateNotices({ root, packages: pkgs(), linguistSource: linguist }),
    );
  });
});

describe('notices.mjs CLI', () => {
  it(
    'writes the file and exits 0; exits non-zero on a missing licence text',
    async () => {
      // Each run starts npm, so the two run side by side, one in a copy of the tree whose gamma has no licence text.
      const bad = tempDir('notices-bad-');
      try {
        cpSync(root, bad, { recursive: true });
        pkg(bad, 'gamma', '3.0.0', 'MIT', {}, {});
        const run = (dir: string) => {
          const out = join(dir, 'out', 'THIRD_PARTY_NOTICES.txt');
          return {
            out,
            done: execFileAsync(process.execPath, [script, '--root', dir, '--out', out, '--linguist', linguist]),
          };
        };
        const good = run(root);
        // The failing run can end before the good one does, so its outcome is taken at once: a rejection nobody is waiting for yet is an unhandled one.
        const failure = run(bad).done.then(
          () => null,
          (e: unknown) => e,
        );
        await good.done;
        expect(readFileSync(good.out, 'utf8')).toContain('ALPHA LICENCE TEXT');
        expect(await failure).toBeInstanceOf(Error);
      } finally {
        rmSync(bad, { recursive: true, force: true });
      }
    },
    NPM_TIMEOUT,
  );
});
