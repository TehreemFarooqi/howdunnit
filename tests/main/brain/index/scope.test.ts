import { tempDir } from '../../../helpers/temp';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { mkdirSync } from 'node:fs';
import { homedir, tmpdir } from 'node:os';
import { join } from 'node:path';
import { encodeProjectPath } from '../../../../src/main/brain/index/paths';
import { commandPaths, outsidePath, sharedNames } from '../../../../src/main/brain/index/scope';

const ROOT = 'D:\\proj';
const touchesOutside = (cmd: string) => commandPaths(cmd, ROOT).some((p) => outsidePath(p, ROOT, [ROOT]));

// Windows shell variables, supplied here when the host has none. The cases below judge those paths; they do not read the host's profile.
const winShell: Record<string, string> = {
  LOCALAPPDATA: 'C:\\Users\\someone\\AppData\\Local',
  TEMP: 'C:\\Users\\someone\\AppData\\Local\\Temp',
};
const addedWinShell: string[] = [];
beforeAll(() => {
  // os.tmpdir() reads TEMP when TMPDIR is unset. Keep the host temp folder, then supply the Windows variables.
  if (process.env.TMPDIR === undefined) {
    process.env.TMPDIR = tmpdir();
    addedWinShell.push('TMPDIR');
  }
  for (const [name, value] of Object.entries(winShell)) {
    if (process.env[name] === undefined) {
      process.env[name] = value;
      addedWinShell.push(name);
    }
  }
});
afterAll(() => {
  for (const name of addedWinShell) delete process.env[name];
});

describe('commandPaths', () => {
  it('keeps a quoted path with spaces whole and resolves it', () => {
    expect(commandPaths('cd "C:\\Users\\x\\OneDrive - Org\\proj" && npm test', ROOT)).toEqual([
      'C:\\Users\\x\\OneDrive - Org\\proj',
    ]);
  });

  it('resolves Git Bash drive paths and relative paths that climb out', () => {
    expect(commandPaths('cat /c/other/notes.md | head', ROOT)).toEqual(['C:\\other\\notes.md']);
    expect(commandPaths('ls ../sibling', ROOT)).toEqual(['D:\\sibling']);
    expect(commandPaths('git diff HEAD~1..HEAD', ROOT)).toEqual([]);
  });

  it('follows cd within the command', () => {
    expect(commandPaths('cd web && cat ../package.json', ROOT)).toEqual(['D:\\proj\\web', 'D:\\proj\\package.json']);
  });
});

describe('commands that reach another folder', () => {
  it.each([
    'cat /c/other/notes.md | head',
    'powershell -NoProfile -Command "Get-Content \'D:\\other\\notes.md\'"',
    'bash -c "cat D:/other/notes.md"',
    "node -e \"console.log(require('fs').readFileSync('D:/other/x.txt','utf8'))\"",
    'python -c "print(open(\'D:/other/x.txt\').read())"',
    "[IO.File]::ReadAllText('D:\\other\\x.txt')",
    "echo Here's the plan; cat \"D:\\other\\notes.md\"; echo 'done'",
    'cat $USERPROFILE/other/notes.md',
    'cat ${HOME}/notes.md',
    'ls ~/notes',
    'Get-Content $env:APPDATA\\other\\x.json',
    'type %TEMP%\\other.txt',
    'cat /tmp/other.txt',
    'cat //server/share/x.txt',
    "python - <<'EOF'\nprint(open('D:/other/x.txt').read())\nEOF",
    "python - <<'EOF'\nfiles = [\n  'D:/other/a.txt',\n]\nEOF",
    "$s = @'\nGet-Content D:\\other\\x.txt\n'@\nInvoke-Expression $s",
    'ls ../sibling',
    'cd .. && ls',
    'X=/d/other; cat $X/a',
    'tool --config=D:\\other\\c.json',
  ])('%s', (cmd) => expect(touchesOutside(cmd)).toBe(true));
});

describe('commands that stay in the project', () => {
  it.each([
    'cd "D:\\proj\\sub dir" && npm test',
    '"C:\\Program Files\\nodejs\\node.exe" build.js 2>/dev/null',
    'npm test > NUL',
    'git diff HEAD~1..HEAD',
    'taskkill /F /IM node.exe',
    'cmd /c npm test',
    'dir /s /b *.ts',
    'findstr /s /i "TODO" *.ts',
    "cat > src/a.ts << 'EOF'\nimport { h } from '../utils/h';\nexport const root = 'D:\\proj';\nEOF",
    'cd web && cat ../package.json',
    'PY="$LOCALAPPDATA/Programs/Python/Python312/python.exe"; $PY x.py',
    'export PATH="/c/Program Files/Git/usr/bin:$PATH"',
    'ls "$env:TEMP\\claude\\D--proj\\s1\\scratchpad"',
    'for f in src/*.ts; do cat $f/x; done',
    "python - <<'EOF'\nprint(open(r'D:\\proj\\data.json').read())\nEOF",
    "git commit -F - <<'EOF'\nfix: paths\nEOF",
    'cat <<< "hello"',
    String.raw`python - <<'EOF'
print(f"\\ngate: {x}")
x = "\\r\\n\\"
y = re.findall(r'\\\\?"([A-Za-z_]*[Uu]rl)\\\\?"', s)
th = '<th align=\\"right\\">'
EOF`,
    String.raw`python - <<'EOF'
os.chdir(r"D:\proj\sub dir")
EOF`,
    String.raw`$sp = "D:\proj\tmp"; cmd /c "rd /s /q \\?\$sp\lr"`,
  ])('%s', (cmd) => expect(touchesOutside(cmd)).toBe(false));

  it('reads a path with spaces whole: escaped in shell text, or quoted after a prefix in a script', () => {
    const root = 'D:\\my proj';
    const out = (cmd: string) => commandPaths(cmd, root).some((p) => outsidePath(p, root, [root]));
    expect(out(String.raw`cat /d/my\ proj/a.txt`)).toBe(false);
    expect(out(`python - <<'EOF'\nos.chdir(r"D:\\my proj\\sub")\nEOF`)).toBe(false);
  });

  it('still finds UNC and long-path-prefixed paths', () => {
    expect(touchesOutside(String.raw`cat \\fileserver\share\notes.md`)).toBe(true);
    expect(touchesOutside(String.raw`type \\?\D:\other\x.txt`)).toBe(true);
  });
});

describe('outsidePath', () => {
  it('compares Git Bash and Windows spellings of the project', () => {
    expect(outsidePath('/d/proj/src/a.ts', ROOT, [ROOT])).toBe(false);
    expect(outsidePath('d:/PROJ/src', ROOT, [ROOT])).toBe(false);
    expect(outsidePath('/c/other/a.ts', ROOT, [ROOT])).toBe(true);
  });

  it('resolves home-relative and relative paths before comparing', () => {
    expect(outsidePath('~/notes.md', ROOT, [ROOT])).toBe(true);
    expect(outsidePath('../sibling', ROOT, [ROOT])).toBe(true);
    expect(outsidePath('src/a.ts', ROOT, [ROOT])).toBe(false);
    const inHome = join(homedir(), 'code', 'proj');
    expect(outsidePath('~/code/proj/src/a.ts', inHome, [inHome])).toBe(false);
  });

  it('treats Claude Code’s temp folder for the project as part of it, and no other project’s', () => {
    const temp = 'C:\\Users\\x\\AppData\\Local\\Temp\\claude';
    expect(outsidePath(`${temp}\\D--proj\\0b1c-session\\scratchpad\\probe.mjs`, ROOT, [ROOT])).toBe(false);
    expect(outsidePath(`${temp}\\d--proj\\0b1c-session\\tasks\\b1.output`, ROOT, [ROOT])).toBe(false);
    expect(outsidePath(`${temp}\\D--other\\0b1c-session\\scratchpad\\probe.mjs`, ROOT, [ROOT])).toBe(true);
    expect(outsidePath(`${temp}\\D--proj-old\\s\\scratchpad\\a.txt`, ROOT, [ROOT])).toBe(true);
  });

  it('also accepts the temp folder of a session that started in a project subfolder', () => {
    const p = 'C:\\Users\\x\\AppData\\Local\\Temp\\claude\\D--proj-web\\s1\\scratchpad\\probe.txt';
    expect(outsidePath(p, 'D:\\proj\\web', [ROOT])).toBe(true);
    expect(outsidePath(p, 'D:\\proj\\web', [ROOT], { sessionDirs: ['D:\\proj\\web'] })).toBe(false);
  });

  it('accepts Claude Code’s folder for the project only inside a temp folder', () => {
    expect(outsidePath('D:\\other\\claude\\D--proj\\s1\\notes.md', ROOT, [ROOT])).toBe(true);
    expect(outsidePath('C:\\Users\\x\\AppData\\Local\\Temp\\other\\claude\\D--proj\\s1\\notes.md', ROOT, [ROOT])).toBe(
      true,
    );
  });

  it('accepts another session’s temp folder only while no other folder shares the project’s encoded name', () => {
    const at = (sid: string) => `C:\\Users\\x\\AppData\\Local\\Temp\\claude\\D--proj\\${sid}\\scratchpad\\a.txt`;
    const shared = { sessionIds: ['own-sid'], sharedNames: ['d--proj'] };
    expect(outsidePath(at('other-sid'), ROOT, [ROOT], shared)).toBe(true);
    expect(outsidePath(at('own-sid'), ROOT, [ROOT], shared)).toBe(false);
    expect(outsidePath(at('other-sid'), ROOT, [ROOT], { sessionIds: ['own-sid'] })).toBe(false);
  });

  it('finds another existing folder that Claude Code would file under the same name', async () => {
    const base = tempDir('enc-');
    for (const d of ['example-app', 'example_app', 'solo']) mkdirSync(join(base, d));
    const folder = join(base, 'example-app');
    const encoded = encodeProjectPath(folder);
    expect(await sharedNames([folder])).toEqual(process.platform === 'win32' ? [encoded.toLowerCase()] : []);
    expect(await sharedNames([join(base, 'solo')])).toEqual([]);
  });

  it('reads a parent folder only when its child name has a character the encoding replaces', async () => {
    const reads: string[] = [];
    const readdir = async (dir: string): Promise<string[]> => {
      reads.push(dir);
      return [];
    };
    expect(await sharedNames(['C:\\Users\\x\\work\\app'], readdir)).toEqual([]);
    expect(reads).toEqual([]);
    expect(await sharedNames(['C:\\Users\\x\\work\\example-app'], readdir)).toEqual([]);
    expect(reads).toEqual(['C:\\Users\\x\\work']);
  });

  it('does not count installed programs as another project', () => {
    expect(outsidePath('C:\\Program Files\\Git\\etc\\gitconfig', ROOT, [ROOT])).toBe(false);
    expect(
      outsidePath('C:\\Users\\y\\AppData\\Local\\Programs\\Python\\Python312\\Lib\\json\\__init__.py', ROOT, [ROOT]),
    ).toBe(false);
    expect(outsidePath('C:\\Users\\y\\AppData\\Local\\Microsoft\\WinGet\\Links', ROOT, [ROOT])).toBe(false);
    expect(outsidePath('C:\\Users\\y\\AppData\\Local\\Microsoft\\WindowsApps\\python3', ROOT, [ROOT])).toBe(false);
  });

  it('exempts only real program folders, never a look-alike path or ProgramData', () => {
    expect(outsidePath('D:\\other\\appdata\\local\\programs\\notes.md', ROOT, [ROOT])).toBe(true);
    expect(outsidePath('D:\\work\\Program Files\\notes.md', ROOT, [ROOT])).toBe(true);
    expect(outsidePath('C:\\ProgramData\\Jenkins\\workspace\\other\\a.ts', ROOT, [ROOT])).toBe(true);
  });
});

describe('variables in commands', () => {
  it('treats a path under a variable it cannot resolve as outside', () => {
    expect(touchesOutside('cat $Q/notes.md')).toBe(true);
    expect(touchesOutside('Get-Content $env:NO_SUCH_VAR_123\\x.txt')).toBe(true);
    expect(touchesOutside('echo $UNSET_NAME')).toBe(false);
  });

  it('follows the command’s own assignments and loop variables', () => {
    expect(touchesOutside('SP="D:/proj/tmp"; cat $SP/x')).toBe(false);
    expect(touchesOutside('export WS=/d/proj/ws && ls $WS/a')).toBe(false);
    expect(touchesOutside('$sp = "D:\\proj\\x"; Get-Content $sp\\y')).toBe(false);
    expect(touchesOutside('$sp="D:\\proj\\x"; Get-Content "$sp\\y"')).toBe(false);
    expect(touchesOutside('$sp = "D:\\other"; Get-Content "$sp\\y"')).toBe(true);
    expect(touchesOutside('for f in src/*.ts; do cat $f/x; done')).toBe(false);
    expect(touchesOutside('foreach ($f in Get-ChildItem src) { Get-Content $f/x }')).toBe(false);
    expect(touchesOutside('Get-ChildItem *.json | ForEach-Object { Get-Content $_\\x }')).toBe(false);
  });
});

const POSIX_ROOT = '/home/me/app';

describe('POSIX absolute paths', () => {
  it('reports another folder and not a relative path inside the project', () => {
    expect(outsidePath('/home/me/other/x.txt', POSIX_ROOT, [POSIX_ROOT])).toBe(true);
    expect(outsidePath('/home/me/app/src/x.ts', POSIX_ROOT, [POSIX_ROOT])).toBe(false);
    expect(commandPaths('cat /home/me/other/x.txt', POSIX_ROOT)).toEqual(['/home/me/other/x.txt']);
    expect(commandPaths('cat src/x.ts', POSIX_ROOT)).toEqual([]);
  });

  it('keeps a prefix sibling and a different case outside', () => {
    expect(outsidePath('/a/app2/x', '/a/app', ['/a/app'])).toBe(true);
    expect(outsidePath('/a/App/x', '/a/app', ['/a/app'])).toBe(true);
    expect(outsidePath('/a/app/src/x.ts', '/a/app', ['/a/app'])).toBe(false);
  });

  it('follows cd into another folder, and a climb to the parent', () => {
    expect(commandPaths('cd /home/me/other && cat x.txt', POSIX_ROOT)).toEqual(['/home/me/other']);
    expect(commandPaths('cd ..', POSIX_ROOT)).toEqual(['/home/me']);
    expect(outsidePath('/home/me', POSIX_ROOT, [POSIX_ROOT])).toBe(true);
  });

  it('resolves HOME, a tilde and ${HOME}, and keeps an unset HOME as written', () => {
    const prev = process.env.HOME;
    try {
      process.env.HOME = '/home/me';
      expect(commandPaths('cat $HOME/other/x', POSIX_ROOT)).toEqual(['/home/me/other/x']);
      expect(commandPaths('cat ~/other/x', POSIX_ROOT)).toEqual(['/home/me/other/x']);
      expect(commandPaths('cat ${HOME}/other/x', POSIX_ROOT)).toEqual(['/home/me/other/x']);
      delete process.env.HOME;
      for (const cmd of ['cat $HOME/other/x', 'cat ${HOME}/other/x', 'cat ~/other/x']) {
        const [path] = commandPaths(cmd, POSIX_ROOT);
        expect(path, cmd).toBe(cmd.slice(4));
        expect(outsidePath(path, POSIX_ROOT, [POSIX_ROOT]), cmd).toBe(true);
      }
    } finally {
      if (prev === undefined) delete process.env.HOME;
      else process.env.HOME = prev;
    }
  });

  it('does not count device files as outside the project', () => {
    for (const path of ['/dev/null', '/dev/stdin', '/dev/stdout', '/dev/stderr', '/dev/fd/2']) {
      expect(outsidePath(path, POSIX_ROOT, [POSIX_ROOT]), path).toBe(false);
    }
    const paths = commandPaths('npm test 2>/dev/null', POSIX_ROOT);
    expect(paths.some((path) => outsidePath(path, POSIX_ROOT, [POSIX_ROOT]))).toBe(false);
    for (const path of ['/dev/sda', '/dev/nullfoo', '/dev/fd/../etc/passwd', '/dev/fd/note']) {
      expect(outsidePath(path, POSIX_ROOT, [POSIX_ROOT]), path).toBe(true);
    }
  });

  it('does not report the program it runs, and mirrors install folders', () => {
    expect(commandPaths('/usr/bin/git status', POSIX_ROOT)).toEqual([]);
    expect(commandPaths('/opt/homebrew/bin/node app.js', POSIX_ROOT)).toEqual([]);
    expect(commandPaths('cat /usr/lib/libz.so', POSIX_ROOT)).toEqual(['/usr/lib/libz.so']);
    expect(outsidePath('/usr/bin/git', POSIX_ROOT, [POSIX_ROOT])).toBe(false);
    expect(outsidePath('/opt/homebrew/bin/node', POSIX_ROOT, [POSIX_ROOT])).toBe(false);
    expect(outsidePath('/usr/lib/libz.so', POSIX_ROOT, [POSIX_ROOT])).toBe(false);
    expect(outsidePath('/Applications/App.app/Contents/MacOS/App', POSIX_ROOT, [POSIX_ROOT])).toBe(false);
    expect(outsidePath('/opt/other/x', POSIX_ROOT, [POSIX_ROOT])).toBe(true);
  });

  it('counts /etc/passwd and a sibling project as outside /work/example', () => {
    const root = '/work/example';
    expect(commandPaths('cat /etc/passwd', root)).toEqual(['/etc/passwd']);
    expect(outsidePath('/etc/passwd', root, [root])).toBe(true);
    expect(commandPaths('cat /work/other/x', root)).toEqual(['/work/other/x']);
    expect(outsidePath('/work/other/x', root, [root])).toBe(true);
    expect(outsidePath('/work/example/src/a.ts', root, [root])).toBe(false);
  });

  it.each([
    ['cat "/home/me/other/my notes.txt"', ['/home/me/other/my notes.txt']],
    ['cat /home/me/other/x.txt,', ['/home/me/other/x.txt']],
    ["python - <<'EOF'\nprint(open('/home/me/other/x.txt').read())\nEOF", ['/home/me/other/x.txt']],
    ['cat src/x.ts', []],
    ['cat $UNSET_SCOPE_VAR/notes.md', ['$UNSET_SCOPE_VAR/notes.md']],
    ['cat /home/me/app/src/../../other/x.txt', ['/home/me/other/x.txt']],
    ['', []],
  ])('reads %s', (cmd, paths) => {
    expect(commandPaths(cmd, POSIX_ROOT)).toEqual(paths);
    for (const path of paths) expect(outsidePath(path, POSIX_ROOT, [POSIX_ROOT])).toBe(true);
  });

  it('counts a Windows temp folder named like a macOS or Linux project as outside: Claude Code makes none for it', () => {
    const own = `C:\\Users\\x\\AppData\\Local\\Temp\\claude\\${encodeProjectPath(POSIX_ROOT)}\\own-sid\\scratchpad\\a.txt`;
    const o = { sessionIds: ['own-sid'], sessionDirs: [POSIX_ROOT] };
    expect(outsidePath(own, POSIX_ROOT, [POSIX_ROOT], o)).toBe(true);
  });

  // Only a Windows temp path is judged by these names, and on macOS the listing makes the system ask for the whole Desktop.
  it('lists no folder beside a macOS or Linux project', async () => {
    const reads: string[] = [];
    const list = async (dir: string): Promise<string[]> => {
      reads.push(dir);
      return ['example-app'];
    };
    expect(await sharedNames(['/Users/me/Desktop/example_app'], list)).toEqual([]);
    expect(reads).toEqual([]);
  });

  it('counts a nested twin only when that child folder exists', async () => {
    const work = join(tempDir('twin-'), 'work');
    mkdirSync(join(work, 'example_app', 'sub'), { recursive: true });
    mkdirSync(join(work, 'example-app'));
    const root = join(work, 'example_app', 'sub');
    expect(await sharedNames([root])).toEqual([]);
    mkdirSync(join(work, 'example-app', 'sub'));
    const encoded = encodeProjectPath(root);
    expect(await sharedNames([root])).toEqual(process.platform === 'win32' ? [encoded.toLowerCase()] : []);
  });

  it('keeps program folders under /usr/local and /opt/homebrew, and leaves their data folders outside', () => {
    expect(outsidePath('/usr/local/bin/node', POSIX_ROOT, [POSIX_ROOT])).toBe(false);
    expect(outsidePath('/usr/local/lib/x', POSIX_ROOT, [POSIX_ROOT])).toBe(false);
    expect(outsidePath('/usr/local/src/other-project/x', POSIX_ROOT, [POSIX_ROOT])).toBe(true);
    expect(outsidePath('/opt/homebrew/lib/node', POSIX_ROOT, [POSIX_ROOT])).toBe(false);
    expect(outsidePath('/opt/homebrew/var/x', POSIX_ROOT, [POSIX_ROOT])).toBe(true);
  });

  it('reports a two-character root path and not a one-letter switch', () => {
    expect(commandPaths('cat /ab', POSIX_ROOT)).toEqual(['/ab']);
    expect(commandPaths('cat /a', POSIX_ROOT)).toEqual([]);
  });

  it('resolves a variable that expands to a drive path with the Windows rules', () => {
    const prev = process.env.DRIVE_ROOT;
    process.env.DRIVE_ROOT = 'C:/other';
    try {
      expect(commandPaths('cat $DRIVE_ROOT/x.txt', POSIX_ROOT)).toEqual(['C:\\other\\x.txt']);
      expect(outsidePath('$DRIVE_ROOT/x.txt', POSIX_ROOT, [POSIX_ROOT])).toBe(true);
      process.env.DRIVE_ROOT = 'C:\\Program Files';
      expect(outsidePath('$DRIVE_ROOT/Git/etc/gitconfig', POSIX_ROOT, [POSIX_ROOT])).toBe(false);
    } finally {
      if (prev === undefined) delete process.env.DRIVE_ROOT;
      else process.env.DRIVE_ROOT = prev;
    }
  });

  it('uses POSIX rules for a slash root when the host is Windows', () => {
    const previous = process.platform;
    Object.defineProperty(process, 'platform', { value: 'win32' });
    try {
      expect(outsidePath('/a/app/src/x.ts', '/a/app', ['/a/app'])).toBe(false);
      expect(outsidePath('/a/App/x', '/a/app', ['/a/app'])).toBe(true);
      expect(commandPaths('cat /home/someone/other/x.txt', '/home/someone/project-A')).toEqual([
        '/home/someone/other/x.txt',
      ]);
    } finally {
      Object.defineProperty(process, 'platform', { value: previous });
    }
  });
});
