// Generates THIRD_PARTY_NOTICES.txt: every production dependency (from `npm ls --omit=dev --all`) with
// its licence and licence text, plus the GitHub Linguist notice read from the ported-patterns header.
// Fails when a production dependency has no licence text. No dependency.
// Usage: node scripts/notices.mjs [--root <dir>] [--out <file>] [--linguist <file>]
import { execSync } from 'node:child_process';
import { existsSync, mkdirSync, readdirSync, readFileSync, realpathSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { normalizeLicense } from './check-licenses.mjs';

const here = dirname(fileURLToPath(import.meta.url));

/** The file whose licence notice is carried into the notices: the language table the indexer's file policy is built on. */
export const LINGUIST_SOURCE = join(here, '..', 'src', 'main', 'brain', 'index', 'linguist-patterns.ts');
const LICENCE_FILE = /^(licen[cs]e|unlicen[cs]e|copying)([-._].*)?$/i;
const NOTICE_FILE = /^notice([-._].*)?$/i;

/** The production dependency tree of the project in `root`, as npm prints it. */
function npmTree(root) {
  let json;
  try {
    json = execSync('npm ls --omit=dev --all --json --long', {
      cwd: root,
      encoding: 'utf8',
      maxBuffer: 256 * 1024 * 1024,
      stdio: ['ignore', 'pipe', 'pipe'],
    });
  } catch (e) {
    json = e.stdout; // npm ls exits non-zero for tree problems but still prints the tree
    if (!json) throw new Error(`npm ls produced no output: ${String(e.stderr || e.message).trim()}`, { cause: e });
  }
  return json;
}

/** Installed production packages in an `npm ls --json --long` tree: Map "name@version" -> install directory. */
function parsePackages(json) {
  const found = new Map();
  const walk = (deps) => {
    for (const [name, node] of Object.entries(deps ?? {})) {
      if (!node.path || !node.version) continue; // optional or peer dependency that is not installed: not shipped
      const key = `${name}@${node.version}`;
      if (!found.has(key)) found.set(key, node.path);
      walk(node.dependencies);
    }
  };
  walk(JSON.parse(json).dependencies);
  return found;
}

const productionPackages = (root) => parsePackages(npmTree(root));

function licenceTexts(dir) {
  return readdirSync(dir, { withFileTypes: true })
    .filter((d) => d.isFile() && (LICENCE_FILE.test(d.name) || NOTICE_FILE.test(d.name)))
    .map((d) => d.name)
    .sort()
    .map((name) => ({ name, text: readFileSync(join(dir, name), 'utf8').trim(), notice: NOTICE_FILE.test(name) }))
    .filter((f) => f.text);
}

const MIT_TEXT = (holder) => `MIT License

Copyright (c) ${holder}

Permission is hereby granted, free of charge, to any person obtaining a copy
of this software and associated documentation files (the "Software"), to deal
in the Software without restriction, including without limitation the rights
to use, copy, modify, merge, publish, distribute, sublicense, and/or sell
copies of the Software, and to permit persons to whom the Software is
furnished to do so, subject to the following conditions:

The above copyright notice and this permission notice shall be included in all
copies or substantial portions of the Software.

THE SOFTWARE IS PROVIDED "AS IS", WITHOUT WARRANTY OF ANY KIND, EXPRESS OR
IMPLIED, INCLUDING BUT NOT LIMITED TO THE WARRANTIES OF MERCHANTABILITY,
FITNESS FOR A PARTICULAR PURPOSE AND NONINFRINGEMENT. IN NO EVENT SHALL THE
AUTHORS OR COPYRIGHT HOLDERS BE LIABLE FOR ANY CLAIM, DAMAGES OR OTHER
LIABILITY, WHETHER IN AN ACTION OF CONTRACT, TORT OR OTHERWISE, ARISING FROM,
OUT OF OR IN CONNECTION WITH THE SOFTWARE OR THE USE OR OTHER DEALINGS IN THE
SOFTWARE.`;

const APACHE_TEXT = `Apache License
                           Version 2.0, January 2004
                        http://www.apache.org/licenses/

   TERMS AND CONDITIONS FOR USE, REPRODUCTION, AND DISTRIBUTION

   1. Definitions.

      "License" shall mean the terms and conditions for use, reproduction,
      and distribution as defined by Sections 1 through 9 of this document.

      "Licensor" shall mean the copyright owner or entity authorized by
      the copyright owner that is granting the License.

      "Legal Entity" shall mean the union of the acting entity and all
      other entities that control, are controlled by, or are under common
      control with that entity. For the purposes of this definition,
      "control" means (i) the power, direct or indirect, to cause the
      direction or management of such entity, whether by contract or
      otherwise, or (ii) ownership of fifty percent (50%) or more of the
      outstanding shares, or (iii) beneficial ownership of such entity.

      "You" (or "Your") shall mean an individual or Legal Entity
      exercising permissions granted by this License.

      "Source" form shall mean the preferred form for making modifications,
      including but not limited to software source code, documentation
      source, and configuration files.

      "Object" form shall mean any form resulting from mechanical
      transformation or translation of a Source form, including but
      not limited to compiled object code, generated documentation,
      and conversions to other media types.

      "Work" shall mean the work of authorship, whether in Source or
      Object form, made available under the License, as indicated by a
      copyright notice that is included in or attached to the work
      (an example is provided in the Appendix below).

      "Derivative Works" shall mean any work, whether in Source or Object
      form, that is based on (or derived from) the Work and for which the
      editorial revisions, annotations, elaborations, or other modifications
      represent, as a whole, an original work of authorship. For the purposes
      of this License, Derivative Works shall not include works that remain
      separable from, or merely link (or bind by name) to the interfaces of,
      the Work and Derivative Works thereof.

      "Contribution" shall mean any work of authorship, including
      the original version of the Work and any modifications or additions
      to that Work or Derivative Works thereof, that is intentionally
      submitted to Licensor for inclusion in the Work by the copyright owner
      or by an individual or Legal Entity authorized to submit on behalf of
      the copyright owner. For the purposes of this definition, "submitted"
      means any form of electronic, verbal, or written communication sent
      to the Licensor or its representatives, including but not limited to
      communication on electronic mailing lists, source code control systems,
      and issue tracking systems that are managed by, or on behalf of, the
      Licensor for the purpose of discussing and improving the Work, but
      excluding communication that is conspicuously marked or otherwise
      designated in writing by the copyright owner as "Not a Contribution."

      "Contributor" shall mean Licensor and any individual or Legal Entity
      on behalf of whom a Contribution has been received by Licensor and
      subsequently incorporated within the Work.

   2. Grant of Copyright License. Subject to the terms and conditions of
      this License, each Contributor hereby grants to You a perpetual,
      worldwide, non-exclusive, no-charge, royalty-free, irrevocable
      copyright license to reproduce, prepare Derivative Works of,
      publicly display, publicly perform, sublicense, and distribute the
      Work and such Derivative Works in Source or Object form.

   3. Grant of Patent License. Subject to the terms and conditions of
      this License, each Contributor hereby grants to You a perpetual,
      worldwide, non-exclusive, no-charge, royalty-free, irrevocable
      (except as stated in this section) patent license to make, have made,
      use, offer to sell, sell, import, and otherwise transfer the Work,
      where such license applies only to those patent claims licensable
      by such Contributor that are necessarily infringed by their
      Contribution(s) alone or by combination of their Contribution(s)
      with the Work to which such Contribution(s) was submitted. If You
      institute patent litigation against any entity (including a
      cross-claim or counterclaim in a lawsuit) alleging that the Work
      or a Contribution incorporated within the Work constitutes direct
      or contributory patent infringement, then any patent licenses
      granted to You under this License for that Work shall terminate
      as of the date such litigation is filed.

   4. Redistribution. You may reproduce and distribute copies of the
      Work or Derivative Works thereof in any medium, with or without
      modifications, and in Source or Object form, provided that You
      meet the following conditions:

      (a) You must give any other recipients of the Work or
          Derivative Works a copy of this License; and

      (b) You must cause any modified files to carry prominent notices
          stating that You changed the files; and

      (c) You must retain, in the Source form of any Derivative Works
          that You distribute, all copyright, patent, trademark, and
          attribution notices from the Source form of the Work,
          excluding those notices that do not pertain to any part of
          the Derivative Works; and

      (d) If the Work includes a "NOTICE" text file as part of its
          distribution, then any Derivative Works that You distribute must
          include a readable copy of the attribution notices contained
          within such NOTICE file, excluding those notices that do not
          pertain to any part of the Derivative Works, in at least one
          of the following places: within a NOTICE text file distributed
          as part of the Derivative Works; within the Source form or
          documentation, if provided along with the Derivative Works; or,
          within a display generated by the Derivative Works, if and
          wherever such third-party notices normally appear. The contents
          of the NOTICE file are for informational purposes only and
          do not modify the License. You may add Your own attribution
          notices within Derivative Works that You distribute, alongside
          or as an addendum to the NOTICE text from the Work, provided
          that such additional attribution notices cannot be construed
          as modifying the License.

      You may add Your own copyright statement to Your modifications and
      may provide additional or different license terms and conditions
      for use, reproduction, or distribution of Your modifications, or
      for any such Derivative Works as a whole, provided Your use,
      reproduction, and distribution of the Work otherwise complies with
      the conditions stated in this License.

   5. Submission of Contributions. Unless You explicitly state otherwise,
      any Contribution intentionally submitted for inclusion in the Work
      by You to the Licensor shall be under the terms and conditions of
      this License, without any additional terms or conditions.
      Notwithstanding the above, nothing herein shall supersede or modify
      the terms of any separate license agreement you may have executed
      with Licensor regarding such Contributions.

   6. Trademarks. This License does not grant permission to use the trade
      names, trademarks, service marks, or product names of the Licensor,
      except as required for reasonable and customary use in describing the
      origin of the Work and reproducing the content of the NOTICE file.

   7. Disclaimer of Warranty. Unless required by applicable law or
      agreed to in writing, Licensor provides the Work (and each
      Contributor provides its Contributions) on an "AS IS" BASIS,
      WITHOUT WARRANTIES OR CONDITIONS OF ANY KIND, either express or
      implied, including, without limitation, any warranties or conditions
      of TITLE, NON-INFRINGEMENT, MERCHANTABILITY, or FITNESS FOR A
      PARTICULAR PURPOSE. You are solely responsible for determining the
      appropriateness of using or redistributing the Work and assume any
      risks associated with Your exercise of permissions under this License.

   8. Limitation of Liability. In no event and under no legal theory,
      whether in tort (including negligence), contract, or otherwise,
      unless required by applicable law (such as deliberate and grossly
      negligent acts) or agreed to in writing, shall any Contributor be
      liable to You for damages, including any direct, indirect, special,
      incidental, or consequential damages of any character arising as a
      result of this License or out of the use or inability to use the
      Work (including but not limited to damages for loss of goodwill,
      work stoppage, computer failure or malfunction, or any and all
      other commercial damages or losses), even if such Contributor
      has been advised of the possibility of such damages.

   9. Accepting Warranty or Additional Liability. While redistributing
      the Work or Derivative Works thereof, You may choose to offer,
      and charge a fee for, acceptance of support, warranty, indemnity,
      or other liability obligations and/or rights consistent with this
      License. However, in accepting such obligations, You may act only
      on Your own behalf and on Your sole responsibility, not on behalf
      of any other Contributor, and only if You agree to indemnify,
      defend, and hold each Contributor harmless for any liability
      incurred by, or claims asserted against, such Contributor by reason
      of your accepting any such warranty or additional liability.

   END OF TERMS AND CONDITIONS`;

function authorName(author) {
  const raw = typeof author === 'string' ? author : author?.name;
  return typeof raw === 'string' ? raw.replace(/\s*[<(].*$/, '').trim() : '';
}

function repositoryUrl(manifest) {
  const raw = typeof manifest.repository === 'string' ? manifest.repository : manifest.repository?.url;
  return typeof raw === 'string'
    ? raw
        .replace(/^git\+/, '')
        .replace(/^git:\/\//, 'https://')
        .replace(/\.git$/, '')
    : '(no repository declared)';
}

/** Standard text for a package that ships no licence file; the holder comes from package.json. */
function fallbackText(key, fallback, manifest) {
  const holder = fallback.holder || authorName(manifest.author);
  const missing = `Copyright holder not declared by the package; see ${repositoryUrl(manifest)}`;
  if (fallback.license === 'MIT') return MIT_TEXT(holder || missing);
  if (fallback.license === 'Apache-2.0')
    return `${holder ? `Copyright (c) ${holder}` : missing}

${APACHE_TEXT}`;
  throw new Error(
    `Fallback for ${key} names licence ${fallback.license}, which has no vendored text (MIT and Apache-2.0 only)`,
  );
}

/** The leading `//` comment block of the Linguist-derived source, without the comment markers. */
function linguistNotice(file) {
  const lines = [];
  for (const line of readFileSync(file, 'utf8').split(/\r?\n/)) {
    if (!line.startsWith('//')) break;
    lines.push(line.replace(/^\/\/ ?/, ''));
  }
  const text = lines.join('\n').trim();
  if (!text.includes('Copyright')) throw new Error(`No Linguist copyright notice found in ${file}`);
  return text;
}

/** Models shipped as files (not npm packages): name, source, licence, and the licence text from the model folder. */
export const SHIPPED_MODELS = [
  {
    name: 'snowflake-arctic-embed-s (8-bit quantized ONNX)',
    source: 'https://huggingface.co/Snowflake/snowflake-arctic-embed-s',
    license: 'Apache-2.0',
    dir: join('resources', 'models', 'snowflake-arctic-embed-s'),
  },
];

function modelSection(root, model) {
  const file = resolve(root, model.dir, 'LICENSE');
  if (!existsSync(file)) throw new Error(`No licence text found for shipped model ${model.name} (expected ${file})`);
  return `${model.name}\nSource: ${model.source}\nLicense: ${model.license}\n\n${readFileSync(file, 'utf8').trim()}`;
}

/** The folder the shipped typefaces live in, from the root of the repository. */
export const FONTS_DIR = join('src', 'renderer', 'common', 'design', 'fonts');

/** Typefaces shipped as files: family, font file, licence, copyright line and the licence text file. */
export const SHIPPED_FONTS = [
  {
    family: 'Bricolage Grotesque',
    file: 'BricolageGrotesque.ttf',
    license: 'OFL-1.1',
    copyright: 'Copyright 2022 The Bricolage Grotesque Project Authors (https://github.com/ateliertriay/bricolage)',
    licenseFile: join('src', 'renderer', 'common', 'design', 'fonts', 'BricolageGrotesque-OFL.txt'),
  },
  {
    family: 'Martian Mono',
    file: 'MartianMono.ttf',
    license: 'OFL-1.1',
    copyright: 'Copyright 2021 The Martian Mono Project Authors (https://github.com/evilmartians/mono)',
    licenseFile: join('src', 'renderer', 'common', 'design', 'fonts', 'MartianMono-OFL.txt'),
  },
  {
    family: 'Doto',
    file: 'Doto.ttf',
    license: 'OFL-1.1',
    copyright: 'Copyright 2024 The Doto Project Authors (https://github.com/oliverlalan/Doto)',
    licenseFile: join('src', 'renderer', 'common', 'design', 'fonts', 'Doto-OFL.txt'),
  },
  // Copyright line taken from the font's own name table ("(c) 2010 by Font Diner, Inc."); the Apache text has no holder line.
  {
    family: 'Permanent Marker',
    file: 'PermanentMarker.ttf',
    license: 'Apache-2.0',
    copyright: 'Copyright (c) 2010 Font Diner, Inc.',
    licenseFile: join('src', 'renderer', 'common', 'design', 'fonts', 'PermanentMarker-LICENSE.txt'),
  },
];

/** A font file in `dir` that no entry of `fonts` names would ship without its licence in the notices, so notice generation stops. */
function checkFontsListed(dir, fonts) {
  const named = new Set(fonts.map((f) => f.file));
  const unlisted = readdirSync(dir).filter((n) => /\.(ttf|otf|woff2?)$/i.test(n) && !named.has(n));
  if (unlisted.length)
    throw new Error(`Font files with no entry in SHIPPED_FONTS, so no licence in the notices: ${unlisted.join(', ')}`);
}

function fontSection(root, font) {
  const file = resolve(root, font.licenseFile);
  if (!existsSync(file)) throw new Error(`No licence text found for shipped font ${font.family} (expected ${file})`);
  return `${font.family}
License: ${font.license}
${font.copyright}

${readFileSync(file, 'utf8').trim()}`;
}

/**
 * Who wrote the grammar `.wasm` files copied into out/main/grammars: the build-time package they come from and, by grammar id (the
 * ids of src/main/brain/index/lang/grammars.json), each upstream grammar's source, licence and copyright line. THIRD_PARTY_NOTICES.md
 * quotes the same lines.
 */
const grammarFile = JSON.parse(readFileSync(join(here, 'grammar-notices.json'), 'utf8'));
export const GRAMMAR_NOTICES = {
  ...grammarFile,
  // The version is the one installed, which is the one the grammar files are copied from; it is not written down a second time.
  // It is read when asked for, so importing this file does not need node_modules.
  package: {
    ...grammarFile.package,
    get version() {
      const file = join(here, '..', 'node_modules', grammarFile.package.name, 'package.json');
      if (!existsSync(file))
        throw new Error(`${grammarFile.package.name} is not installed, so its version is unknown. Run npm ci first.`);
      return JSON.parse(readFileSync(file, 'utf8')).version;
    },
  },
};

/** The MIT holder text of a copyright line: the line without its leading "Copyright (c)". */
const holderOf = (copyright) => copyright.replace(/^Copyright \(c\)\s*/, '');

function mitHolderSection(entry, label) {
  if (entry.license !== 'MIT')
    throw new Error(`${label} names licence ${entry.license}, which has no vendored text (MIT only)`);
  return MIT_TEXT(holderOf(entry.copyright));
}

/** The grammar files shipped with the app: the package they were built by, then each grammar with its upstream, then every distinct MIT text. */
function grammarSection({ package: pkg, grammars }) {
  const dash = '-'.repeat(72);
  const head = `${pkg.name}@${pkg.version} (build-time dependency; its grammar files are copied into the app)
Source: ${pkg.source}
License: ${pkg.license}

${mitHolderSection(pkg, pkg.name)}`;
  const entries = Object.entries(grammars).map(
    ([id, g]) => `tree-sitter-${id}.wasm
Source: ${g.source}
Built from: ${g.builtFrom}
License: ${g.license}
${g.copyright}`,
  );
  const texts = new Map();
  for (const [id, g] of Object.entries(grammars))
    if (!texts.has(g.copyright)) texts.set(g.copyright, mitHolderSection(g, `tree-sitter-${id}.wasm`));
  return [head, entries.join('\n\n'), [...texts.values()].join(`\n\n${dash}\n\n`)].join(`\n\n${dash}\n\n`);
}

/** `fontsDir`, when given, is checked for font files `fonts` does not name. `packages` (Map "name@version" -> install directory) is what `npm ls` finds in `root` unless the caller already has it. */
export function generateNotices({
  root,
  linguistSource,
  fallbacks = [],
  models = [],
  fonts = [],
  fontsDir,
  grammars,
  packages = productionPackages(root),
}) {
  if (fontsDir) checkFontsListed(fontsDir, fonts);
  const missing = [];
  const sections = [];
  for (const key of [...packages.keys()].sort()) {
    const dir = packages.get(key);
    const manifest = JSON.parse(readFileSync(join(dir, 'package.json'), 'utf8'));
    const texts = licenceTexts(dir);
    // A package that ships no licence file passes only through a named, reviewed fallback (exact name@version).
    const fallback = !texts.some((t) => !t.notice)
      ? fallbacks.find((f) => `${f.name}@${f.version}` === key)
      : undefined;
    if (!fallback && !texts.some((t) => !t.notice)) {
      missing.push(key);
      continue;
    }
    const body = fallback
      ? `No licence file is shipped with this package; standard ${fallback.license} text follows.

${fallbackText(key, fallback, manifest)}`
      : texts.map((t) => (texts.length > 1 ? `[${t.name}]\n${t.text}` : t.text)).join('\n\n');
    sections.push(`${key}\nLicense: ${normalizeLicense(manifest.license) ?? '(none declared)'}\n\n${body}`);
  }
  if (missing.length) throw new Error(`No licence text found for production dependencies: ${missing.join(', ')}`);

  const rule = '='.repeat(72);
  return [
    'THIRD-PARTY NOTICES',
    '',
    'howdunnit includes the open-source components listed below. Electron and Chromium ship their own',
    'LICENSE and LICENSES.chromium.html in the installed application folder; those notices are not repeated here.',
    "howdunnit's own licence (MIT) is in resources/LICENSE.txt in the installed application folder.",
    '',
    rule,
    'Code ported from GitHub Linguist',
    rule,
    '',
    linguistNotice(linguistSource),
    '',
    ...(models.length
      ? [
          rule,
          `Models shipped with the application (${models.length})`,
          rule,
          '',
          models.map((m) => modelSection(root, m)).join(`\n\n${'-'.repeat(72)}\n\n`),
          '',
        ]
      : []),
    ...(fonts.length
      ? [
          rule,
          'Fonts shipped with the app',
          rule,
          '',
          fonts.map((f) => fontSection(root, f)).join(`

${'-'.repeat(72)}

`),
          '',
        ]
      : []),
    ...(grammars
      ? [
          rule,
          `Tree-sitter grammars shipped with the app (${Object.keys(grammars.grammars).length})`,
          rule,
          '',
          grammarSection(grammars),
          '',
        ]
      : []),
    rule,
    `Production dependencies (${sections.length})`,
    rule,
    '',
    sections.join(`\n\n${'-'.repeat(72)}\n\n`),
    '',
  ].join('\n');
}

function main() {
  const args = process.argv.slice(2);
  const opt = (flag, fallback) => (args.includes(flag) ? args[args.indexOf(flag) + 1] : fallback);
  const root = resolve(opt('--root', join(here, '..')));
  const out = resolve(opt('--out', join(root, 'out', 'THIRD_PARTY_NOTICES.txt')));
  const linguistSource = resolve(opt('--linguist', LINGUIST_SOURCE));
  try {
    const text = generateNotices({
      root,
      linguistSource,
      fallbacks: JSON.parse(readFileSync(join(here, 'notice-fallbacks.json'), 'utf8')),
      models: SHIPPED_MODELS.map((m) => ({ ...m, dir: resolve(here, '..', m.dir) })),
      fonts: SHIPPED_FONTS.map((f) => ({ ...f, licenseFile: resolve(here, '..', f.licenseFile) })),
      fontsDir: resolve(here, '..', FONTS_DIR),
      grammars: GRAMMAR_NOTICES,
    });
    mkdirSync(dirname(out), { recursive: true });
    writeFileSync(out, text);
    console.log(`Wrote ${out} (${text.match(/^Licen[cs]e: /gm)?.length ?? 0} packages).`);
  } catch (e) {
    console.error(e.message);
    process.exit(1);
  }
}

function isMain() {
  if (!process.argv[1] || !existsSync(process.argv[1])) return false;
  try {
    return realpathSync(process.argv[1]) === realpathSync(fileURLToPath(import.meta.url));
  } catch {
    return false;
  }
}

if (isMain()) main();
