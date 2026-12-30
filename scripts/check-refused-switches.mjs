// Starts a packed app the way a program that wants to drive its windows would, and checks that it refuses:
// it must exit with code 1 and name the switch. src/main/switch-guard.ts is the refusal; a fuse check cannot see it.
// Usage: node scripts/check-refused-switches.mjs <the packed app's program>
import { spawn } from 'node:child_process';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import process from 'node:process';
import { clearTimeout, setTimeout } from 'node:timers';
import { pathToFileURL } from 'node:url';

const SWITCH = '--remote-debugging-port';
const WAIT_MS = 30_000;

/** Why a launch with the switch was not a refusal, or null when it was one. `code` is null when the app was stopped. */
export function refusalProblem({ code, stderr }) {
  if (code === null) return `the app kept running with ${SWITCH}`;
  if (code !== 1) return `the app ended with code ${code} and not 1`;
  if (!stderr.includes(SWITCH)) return `the app ended without naming ${SWITCH}: ${stderr.trim() || 'it said nothing'}`;
  return null;
}

/** Runs `program` with the switch, and stops it when it is still running after `waitMs`. */
export function launchWithSwitch(program, args = [], waitMs = WAIT_MS) {
  const env = { ...process.env };
  delete env.ELECTRON_RUN_AS_NODE;
  return new Promise((resolve, reject) => {
    const child = spawn(program, [...args, `${SWITCH}=0`], { env, stdio: ['ignore', 'ignore', 'pipe'] });
    let stderr = '';
    child.stderr.on('data', (chunk) => (stderr += chunk));
    const timer = setTimeout(() => child.kill('SIGKILL'), waitMs);
    child.on('error', reject);
    child.on('exit', (code) => {
      clearTimeout(timer);
      // Its output can arrive just after it ends.
      setTimeout(() => resolve({ code: child.killed ? null : code, stderr }), 200);
    });
  });
}

async function main() {
  const program = process.argv[2];
  if (!program) throw new Error("Usage: node scripts/check-refused-switches.mjs <the packed app's program>");
  const userData = mkdtempSync(join(tmpdir(), 'howdunnit-refused-'));
  // An unpacked Linux app has no root-owned sandbox helper, and Chromium would stop there, before the app's own code.
  const args = [`--user-data-dir=${userData}`, ...(process.platform === 'linux' ? ['--no-sandbox'] : [])];
  try {
    const problem = refusalProblem(await launchWithSwitch(program, args));
    if (problem) throw new Error(problem);
    console.log(`${program} refuses ${SWITCH}.`);
  } finally {
    rmSync(userData, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 });
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  main().catch((error) => {
    console.error(error instanceof Error ? error.message : error);
    process.exitCode = 1;
  });
}
