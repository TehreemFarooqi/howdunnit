import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import {
  checkRelease,
  entitlementProblems,
  parseArgs,
  signatureProblems,
  spctlProblems,
} from '../../scripts/check-mac-signature.mjs';
import { ROOT } from '../helpers/paths';
import { tempDir } from '../helpers/temp';

// Synthetic texts in the shape `codesign --display --verbose=4`, `codesign --display --entitlements - --xml`
// and `spctl --assess -vv` print them. The name and the team are made up.
const TEAM = 'ABCDE12345';

const released = `Executable=/tmp/x/Howdunnit.app/Contents/MacOS/Howdunnit
Identifier=com.howdunnit.app
Format=app bundle with Mach-O thin (arm64)
CodeDirectory v=20500 size=773 flags=0x10000(runtime) hashes=13+7 location=embedded
Hash type=sha256 size=32
Signature size=8980
Authority=Developer ID Application: Example Person (${TEAM})
Authority=Developer ID Certification Authority
Authority=Apple Root CA
Timestamp=28 Dec 2026 at 10:00:00
Info.plist entries=33
TeamIdentifier=${TEAM}
Runtime Version=15.0.0
`;

const adHoc = `Executable=/tmp/x/Howdunnit.app/Contents/MacOS/Howdunnit
Identifier=com.howdunnit.app
CodeDirectory v=20400 size=513 flags=0x2(adhoc) hashes=9+3 location=embedded
Signature=adhoc
Info.plist entries=30
TeamIdentifier=not set
`;

const testSigned = `Executable=/tmp/x/Howdunnit.app/Contents/MacOS/Howdunnit
Identifier=com.howdunnit.app
CodeDirectory v=20500 size=773 flags=0x10000(runtime) hashes=13+7 location=embedded
Signature size=4000
Authority=Howdunnit CI test
Signed Time=28 Dec 2026 at 10:00:00
TeamIdentifier=not set
`;

const plist = (...keys: string[]) =>
  `<?xml version="1.0" encoding="UTF-8"?><!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "https://www.apple.com/DTDs/PropertyList-1.0.dtd"><plist version="1.0"><dict>${keys
    .map((key) => `<key>${key}</key><true/>`)
    .join('')}</dict></plist>`;

const JIT = 'com.apple.security.cs.allow-jit';
const AUDIO = 'com.apple.security.device.audio-input';
const LIBRARIES = 'com.apple.security.cs.disable-library-validation';
const DEBUG = 'com.apple.security.get-task-allow';

const accepted = {
  ok: true,
  text: `/tmp/x/Howdunnit.app: accepted
source=Notarized Developer ID
origin=Developer ID Application: Example Person (${TEAM})
`,
};

describe('signatureProblems', () => {
  const problems = (text: string, app = true) => signatureProblems(text, { team: TEAM, app }).join('\n');

  it('passes a release signature, of the app and of the disk image', () => {
    expect(problems(released)).toBe('');
    expect(problems(released.replace('0x10000(runtime)', '0x0(none)'), false)).toBe('');
  });

  it('fails an ad-hoc signature', () => {
    const text = problems(adHoc);
    expect(text).toContain('ad-hoc');
    expect(text).toContain('no Developer ID Application authority');
    expect(text).toContain('not set');
    expect(text).toContain('hardened runtime');
    expect(text).toContain('secure timestamp');
  });

  it('fails a test certificate, which has no authority of Apple, team or secure timestamp', () => {
    const text = problems(testSigned);
    expect(text).toContain('no Developer ID Application authority');
    expect(text).toContain('not set');
    expect(text).toContain('secure timestamp');
  });

  it('fails a certificate of another kind, and another team', () => {
    expect(problems(released.replace('Developer ID Application:', 'Apple Development:'))).toContain(
      'no Developer ID Application authority',
    );
    expect(problems(released.replace(`TeamIdentifier=${TEAM}`, 'TeamIdentifier=ZZZZZ99999'))).toContain('ZZZZZ99999');
  });

  it('fails an app without the hardened runtime', () => {
    expect(problems(released.replace('0x10000(runtime)', '0x0(none)'))).toContain('hardened runtime');
  });

  it('fails a file that is not signed', () => {
    expect(problems('/tmp/x/Howdunnit.dmg: code object is not signed at all\n', false)).toContain('authority');
  });
});

describe('entitlementProblems', () => {
  it('passes exactly the release entitlements, the ones the pack uses', () => {
    expect(entitlementProblems(plist(JIT, AUDIO))).toEqual([]);
    expect(entitlementProblems(readFileSync(join(ROOT, 'build', 'mac-account', 'entitlements.plist'), 'utf8'))).toEqual(
      [],
    );
  });

  it.each([LIBRARIES, DEBUG])('fails %s', (key) => {
    expect(entitlementProblems(plist(JIT, AUDIO, key)).join('\n')).toContain(key);
  });

  it('fails a missing or a false one, and no entitlements at all', () => {
    expect(entitlementProblems(plist(JIT)).join('\n')).toContain(AUDIO);
    expect(
      entitlementProblems(plist(JIT, AUDIO).replace(`${AUDIO}</key><true/>`, `${AUDIO}</key><false/>`)),
    ).not.toEqual([]);
    expect(entitlementProblems('')).not.toEqual([]);
  });
});

describe('spctlProblems', () => {
  it('passes what Gatekeeper accepts as notarized', () => {
    expect(spctlProblems(accepted)).toEqual([]);
  });

  it.each([
    ['a rejection', { ok: false, text: '/tmp/x/a.dmg: rejected\nsource=no usable signature\n' }],
    ['a signature Apple did not notarize', { ok: true, text: '/tmp/a: accepted\nsource=Developer ID\n' }],
    ['assessments switched off', { ok: true, text: `${accepted.text}override=security disabled\n` }],
  ])('fails %s', (_name, result) => {
    expect(spctlProblems(result).join('\n')).toContain('spctl');
  });
});

describe('parseArgs', () => {
  const files = ['a.dmg', 'a.zip'];

  it('needs the team the certificate must belong to', () => {
    expect(() => parseArgs(files)).toThrow('--team');
    expect(() => parseArgs(['--team=', ...files])).toThrow('--team');
  });

  it('takes one disk image and one zip', () => {
    expect(parseArgs([`--team=${TEAM}`, 'a.zip', 'a.dmg'])).toEqual({ team: TEAM, dmg: 'a.dmg', zip: 'a.zip' });
    expect(() => parseArgs([`--team=${TEAM}`, 'a.dmg'])).toThrow('zip');
    expect(() => parseArgs([`--team=${TEAM}`, ...files, 'b.zip'])).toThrow('zip');
  });

  it('writes a report only when it knows the commit, and refuses an unknown flag', () => {
    expect(() => parseArgs([`--team=${TEAM}`, '--report=r.json', ...files])).toThrow('--commit');
    expect(() => parseArgs([`--team=${TEAM}`, '--skip-spctl', ...files])).toThrow('--skip-spctl');
  });
});

describe('checkRelease', () => {
  /** The Mac's tools, saying of every item what a release gets, except what `change` answers for. */
  function tools(
    change: (command: string, args: string[]) => { ok: boolean; stdout?: string; stderr?: string } | null,
  ) {
    return (command: string, args: string[]) => {
      // Unpacking the zip and mounting the disk image put the app in the folder asked for.
      const into =
        command === 'ditto' ? args.at(-1) : args[0] === 'attach' ? args[args.indexOf('-mountpoint') + 1] : null;
      if (into) mkdirSync(join(into, 'Howdunnit.app'), { recursive: true });
      const changed = change(command, args);
      if (changed) return { stdout: '', stderr: '', ...changed };
      if (command === 'codesign' && args.includes('--entitlements'))
        return { ok: true, stdout: plist(JIT, AUDIO), stderr: '' };
      if (command === 'codesign') return { ok: true, stdout: '', stderr: released };
      if (command === 'spctl') return { ok: true, stdout: '', stderr: accepted.text };
      if (command === 'plutil') return { ok: true, stdout: '1.2.3\n', stderr: '' };
      return { ok: true, stdout: '', stderr: '' };
    };
  }

  function files() {
    const dir = tempDir('signature-');
    const dmg = join(dir, 'Howdunnit-1.2.3-arm64.dmg');
    const zip = join(dir, 'Howdunnit-1.2.3-arm64.zip');
    writeFileSync(dmg, 'dmg');
    writeFileSync(zip, 'zip!');
    return { dmg, zip, team: TEAM };
  }

  it('passes a release and reports what it checked', () => {
    const { problems, report } = checkRelease(
      files(),
      tools(() => null),
    );
    expect(problems).toEqual([]);
    expect(report).toEqual({
      version: '1.2.3',
      team: TEAM,
      notarized: true,
      files: [
        { name: 'Howdunnit-1.2.3-arm64.dmg', size: 3, sha256: expect.stringMatching(/^[0-9a-f]{64}$/) },
        { name: 'Howdunnit-1.2.3-arm64.zip', size: 4, sha256: expect.stringMatching(/^[0-9a-f]{64}$/) },
      ],
    });
  });

  it('checks the disk image and the app inside each file, and gives no report when one fails', () => {
    const { problems, report } = checkRelease(
      files(),
      tools((command, args) => (command === 'xcrun' ? { ok: false, stderr: `no ticket: ${args.at(-1)}` } : null)),
    );
    expect(problems.filter((p) => p.includes('stapler')).map((p) => p.split(':')[0])).toEqual([
      'disk image',
      'app in the disk image',
      'app in the zip',
    ]);
    expect(report).toBeNull();
  });

  it('fails a signature that does not verify, whatever it says of itself', () => {
    const { problems } = checkRelease(
      files(),
      tools((_command, args) =>
        args.includes('--verify') ? { ok: false, stderr: 'a sealed resource is missing' } : null,
      ),
    );
    expect(problems.join('\n')).toContain('a sealed resource is missing');
  });

  it('assesses the disk image as a thing to open and each app as a thing to run', () => {
    const assessed: string[] = [];
    checkRelease(
      files(),
      tools((command, args) => {
        if (command === 'spctl') assessed.push(args[args.indexOf('--type') + 1]!);
        return null;
      }),
    );
    expect(assessed).toEqual(['open', 'execute', 'execute']);
  });
});
