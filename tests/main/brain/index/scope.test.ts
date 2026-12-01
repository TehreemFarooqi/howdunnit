import { tempDir } from '../../../helpers/temp';
import { describe, it, expect } from 'vitest';
import { mkdirSync } from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';
import { encodeProjectPath } from '../../../../src/main/brain/index/paths';
import { commandPaths, outsidePath, sharedNames } from '../../../../src/main/brain/index/scope';

const ROOT = 'D:\\proj';
const touchesOutside = (cmd: string) => commandPaths(cmd, ROOT).some((p) => outsidePath(p, ROOT, [ROOT]));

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
    expect(await sharedNames([join(base, 'example-app')])).toEqual([
      encodeProjectPath(join(base, 'example-app')).toLowerCase(),
    ]);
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
