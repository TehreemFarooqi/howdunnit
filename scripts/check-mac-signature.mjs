// Checks a release of the paid Mac app as a customer's Mac will: the disk image, and the app inside the disk image and
// inside the zip. Each must be signed with a Developer ID Application certificate of the expected team, with a secure
// timestamp, stapled and accepted by Gatekeeper as notarized; the app also with the hardened runtime and the two release
// entitlements and no others. All code inside the app (helper apps, frameworks and every Mach-O file) must be signed the
// same way; a helper app has the two entitlements, anything else none but those. Runs on a Mac.
// Usage: node scripts/check-mac-signature.mjs --team=<team> [--report=<file> --commit=<sha>] <dmg> <zip>
import { Buffer } from 'node:buffer';
import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import {
  closeSync,
  mkdirSync,
  mkdtempSync,
  openSync,
  readdirSync,
  readFileSync,
  readSync,
  rmSync,
  statSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { basename, join, relative, sep } from 'node:path';
import process from 'node:process';
import { pathToFileURL } from 'node:url';

const USAGE = 'Usage: node scripts/check-mac-signature.mjs --team=<team> [--report=<file> --commit=<sha>] <dmg> <zip>';
const APP = 'Howdunnit.app';
// The app's own program, which the check of the app itself covers.
const PROGRAM = 'Contents/MacOS/Howdunnit';
// The first four bytes of a Mach-O file: thin (32 and 64 bit) and universal, each in either byte order.
const MACH_O = ['feedface', 'feedfacf', 'cefaedfe', 'cffaedfe', 'cafebabe', 'cafebabf', 'bebafeca', 'bfbafeca'];
const AUTHORITY = 'Developer ID Application: ';
// What build/mac-account/entitlements.plist gives the app.
const ENTITLEMENTS = ['com.apple.security.cs.allow-jit', 'com.apple.security.device.audio-input'];

/**
 * What is wrong with a signature as `codesign --display --verbose=4` describes it. `app` is false for a disk image,
 * which runs no code and so has no hardened runtime.
 */
export function signatureProblems(text, { team, app }) {
  const value = (name) => new RegExp(`^${name}=(.*?)\\r?$`, 'm').exec(text)?.[1];
  const flags = /^CodeDirectory .*\bflags=0x[0-9a-f]+\(([^)]*)\)/m.exec(text)?.[1].split(',') ?? [];
  const problems = [];
  if (flags.includes('adhoc') || value('Signature') === 'adhoc') problems.push('the signature is ad-hoc');
  // The first authority is the certificate that signed; the ones after it issued it.
  const authority = value('Authority');
  if (!authority?.startsWith(AUTHORITY))
    problems.push(`no Developer ID Application authority (authority: ${authority ?? 'none'})`);
  const signedBy = value('TeamIdentifier');
  if (signedBy !== team) problems.push(`the team identifier is ${signedBy ?? 'missing'}, not ${team}`);
  if (app && !flags.includes('runtime')) problems.push('the hardened runtime flag is missing');
  // Without Apple's timestamp server codesign prints "Signed Time=", the signing Mac's own clock.
  const timestamp = value('Timestamp');
  if (!timestamp || timestamp === 'none') problems.push('no secure timestamp');
  return problems;
}

/**
 * What is wrong with the entitlements as `codesign --display --entitlements - --xml` prints them. With `all` false
 * the release entitlements may be absent.
 */
export function entitlementProblems(xml, { all = true } = {}) {
  const keys = [...xml.matchAll(/<key>([^<]*)<\/key>/g)].map((match) => match[1]);
  const problems = keys.filter((key) => !ENTITLEMENTS.includes(key)).map((key) => `the entitlement ${key} is not one`);
  for (const key of all ? ENTITLEMENTS : []) {
    const granted = new RegExp(`<key>${key.replaceAll('.', '\\.')}</key>\\s*<true\\s*/>`);
    if (!granted.test(xml)) problems.push(`the entitlement ${key} is missing`);
  }
  return problems;
}

/** What is wrong with what `spctl --assess --verbose=2` said; `ok` is whether it exited 0. */
export function spctlProblems({ ok, text }) {
  const said = text.trim().replace(/\s*\r?\n\s*/g, '; ') || 'nothing';
  // A Mac with assessments switched off accepts anything and says so in an "override=" line.
  const accepted = ok && /^source=Notarized Developer ID\r?$/m.test(text) && !/^override=/m.test(text);
  return accepted ? [] : [`spctl does not accept it as notarized: ${said}`];
}

export function parseArgs(argv) {
  const options = {};
  const files = [];
  for (const arg of argv) {
    const flag = /^--(team|report|commit)=(.+)$/.exec(arg);
    if (flag) options[flag[1]] = flag[2];
    else if (arg.startsWith('--')) throw new Error(`Unknown or empty flag ${arg}.\n${USAGE}`);
    else files.push(arg);
  }
  if (!options.team) throw new Error(`--team is required.\n${USAGE}`);
  if (options.report && !options.commit) throw new Error(`--report needs --commit.\n${USAGE}`);
  const dmg = files.find((file) => file.endsWith('.dmg'));
  const zip = files.find((file) => file.endsWith('.zip'));
  if (files.length !== 2 || !dmg || !zip) throw new Error(`Give one dmg and one zip.\n${USAGE}`);
  return { ...options, dmg, zip };
}

function runTool(command, args) {
  const result = spawnSync(command, args, { encoding: 'utf8' });
  if (result.error) throw result.error;
  return { ok: result.status === 0, stdout: result.stdout, stderr: result.stderr };
}

function isMachO(file) {
  const start = Buffer.alloc(4);
  const fd = openSync(file, 'r');
  try {
    return readSync(fd, start, 0, 4, 0) === 4 && MACH_O.includes(start.toString('hex'));
  } finally {
    closeSync(fd);
  }
}

/**
 * The code inside the app at `app`: helper apps, frameworks and Mach-O files. A symbolic link is not followed, so
 * what a framework links to is listed once.
 */
function nestedCode(app, dir = app) {
  return readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
    const path = join(dir, entry.name);
    if (entry.isDirectory())
      return [...(/\.(app|framework)$/.test(entry.name) ? [path] : []), ...nestedCode(app, path)];
    if (!entry.isFile() || relative(app, path).split(sep).join('/') === PROGRAM) return [];
    return isMachO(path) ? [path] : [];
  });
}

/** The problems of all code inside the app, each with its path in the app. */
function nestedProblems(app, team, run) {
  const items = nestedCode(app);
  if (items.length === 0) return ['it holds no nested code, which an Electron app does: nothing inside it was checked'];
  return items.flatMap((path) => {
    const found = signatureProblems(run('codesign', ['--display', '--verbose=4', path]).stderr, { team, app: true });
    const entitlements = run('codesign', ['--display', '--entitlements', '-', '--xml', path]).stdout;
    found.push(...entitlementProblems(entitlements, { all: path.endsWith('.app') }));
    return found.map((problem) => `${relative(app, path).split(sep).join('/')}: ${problem}`);
  });
}

/** The problems of a disk image, or with `app` of an app bundle, at `path`. */
function itemProblems(path, { team, app }, run) {
  const problems = [];
  const must = (name, args, command = 'codesign') => {
    const result = run(command, args);
    if (!result.ok) problems.push(`${name} failed: ${(result.stderr + result.stdout).trim()}`);
  };
  must('codesign --verify', ['--verify', ...(app ? ['--deep'] : []), '--strict', path]);
  problems.push(...signatureProblems(run('codesign', ['--display', '--verbose=4', path]).stderr, { team, app }));
  if (app)
    problems.push(...entitlementProblems(run('codesign', ['--display', '--entitlements', '-', '--xml', path]).stdout));
  must('stapler validate', ['stapler', 'validate', path], 'xcrun');
  const type = app ? ['execute'] : ['open', '--context', 'context:primary-signature'];
  const assessed = run('spctl', ['--assess', '--type', ...type, '--verbose=2', path]);
  problems.push(...spctlProblems({ ok: assessed.ok, text: assessed.stderr + assessed.stdout }));
  return problems;
}

/** The problems of the one app in `dir`, and the version it says it is. */
function appIn(dir, team, run) {
  const apps = readdirSync(dir).filter((name) => name.endsWith('.app'));
  if (apps.length !== 1 || apps[0] !== APP) return { problems: [`it holds [${apps.join(', ')}], not ${APP}`] };
  const app = join(dir, APP);
  const plist = join(app, 'Contents', 'Info.plist');
  const version = run('plutil', ['-extract', 'CFBundleShortVersionString', 'raw', '-o', '-', plist]).stdout.trim();
  return { problems: [...itemProblems(app, { team, app: true }, run), ...nestedProblems(app, team, run)], version };
}

function fileFacts(file) {
  const sha256 = createHash('sha256').update(readFileSync(file)).digest('hex');
  return { name: basename(file), size: statSync(file).size, sha256 };
}

/** Everything wrong with the release, and when nothing is, what to report of it. `run` runs one of the Mac's tools. */
export function checkRelease({ dmg, zip, team }, run = runTool) {
  const problems = [];
  const add = (where, list) => problems.push(...list.map((problem) => `${where}: ${problem}`));
  const versions = [];
  const dir = mkdtempSync(join(tmpdir(), 'mac-signature-'));
  const mounted = join(dir, 'dmg');
  const unpacked = join(dir, 'zip');
  try {
    add('disk image', itemProblems(dmg, { team, app: false }, run));
    mkdirSync(mounted);
    const attached = run('hdiutil', ['attach', '-readonly', '-nobrowse', '-mountpoint', mounted, dmg]);
    if (!attached.ok) add('disk image', [`it does not mount: ${attached.stderr.trim()}`]);
    else {
      try {
        const found = appIn(mounted, team, run);
        add('app in the disk image', found.problems);
        versions.push(found.version);
      } finally {
        run('hdiutil', ['detach', mounted, '-force']);
      }
    }
    const extracted = run('ditto', ['-x', '-k', zip, unpacked]);
    if (!extracted.ok) add('zip', [`it does not unpack: ${extracted.stderr.trim()}`]);
    else {
      const found = appIn(unpacked, team, run);
      add('app in the zip', found.problems);
      versions.push(found.version);
    }
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
  if (problems.length === 0 && (!versions[0] || versions[0] !== versions[1]))
    problems.push(`the disk image holds version ${versions[0]} and the zip ${versions[1]}`);
  if (problems.length > 0) return { problems, report: null };
  return {
    problems,
    report: { version: versions[0], team, notarized: true, files: [fileFacts(dmg), fileFacts(zip)] },
  };
}

function main() {
  const { commit, report: file, ...release } = parseArgs(process.argv.slice(2));
  if (process.platform !== 'darwin') throw new Error('A Mac signature can be checked only on a Mac.');
  const { problems, report } = checkRelease(release);
  for (const problem of problems) console.error(problem);
  if (problems.length > 0) {
    process.exitCode = 1;
    return;
  }
  const { version, ...rest } = report;
  const text = `${JSON.stringify({ version, commit, ...rest }, null, 2)}\n`;
  if (file) writeFileSync(file, text);
  console.log(text);
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  try {
    main();
  } catch (error) {
    console.error(error instanceof Error ? error.message : error);
    process.exitCode = 1;
  }
}
