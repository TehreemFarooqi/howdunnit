import { mkdirSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { encodeProjectPath } from '../../src/main/brain/index/paths';

/** Fake credentials, built at runtime so secret scanners never see a literal one in the repo. */
export const FAKE = {
  configKey: ['sk-', 'proj-', 'Demo7Key'.repeat(5)].join(''),
  envSecret: ['whsec', '_', 'Demo9Env'.repeat(4)].join(''),
};

export interface DemoPaths {
  base: string;
  project: string;
  claude: string;
  oldLocation: string;
  otherProject: string;
}

const FILES: Record<string, string> = {
  'README.md':
    '# Howdunnit Billing Sample\n\nInvoices customers on the 1st of every month.\n\n## Deploy\n\nSee docs/runbook.md.\n',
  'CLAUDE.md': '# Notes for Claude\n\nRun tests with `npm test`. Deploy only through scripts/ship.py.\n',
  'docs/runbook.md':
    '# Runbook\n\n## Alerts\n\nFailure alerts go from Azure Monitor to the Logic App la-billing-alerts, which emails the on-call alias.\n\n## Rollback\n\nRun `python scripts/ship.py --rollback` to return to the previous build.\n',
  'scripts/ship.py':
    'import sys\n\n\ndef ship(service, env):\n    """Upload the build to the <service>-<env> slot and swap it live."""\n    print(f"shipping {service} to {env}")\n\n\nif __name__ == "__main__":\n    ship(sys.argv[1], sys.argv[2])\n',
  'scripts/alerts.py':
    '# Failure alerts go from Azure Monitor to the Logic App la-billing-alerts, which emails the on-call alias.\nALERT_LOGIC_APP = "la-billing-alerts"\n',
  'src/queue.ts':
    '// Jobs are claimed with Postgres SELECT ... FOR UPDATE SKIP LOCKED.\nexport function claimJobs(limit: number): string {\n  return "SELECT id FROM jobs FOR UPDATE SKIP LOCKED LIMIT " + limit;\n}\n',
  'src/invoice.ts':
    '// Proration uses calendar days, not business days.\nexport function prorate(amountCents: number, daysUsed: number, daysInMonth: number): number {\n  return Math.round((amountCents * daysUsed) / daysInMonth);\n}\n',
};

/**
 * A small synthetic project with Claude Code history, written under `base`. It contains:
 * - its own sessions (one started in a subfolder) and a subagent run;
 * - a session that wandered into a look-alike project, and one from an old location (both must be excluded);
 * - a look-alike project sharing the name prefix (must never mix in);
 * - fake secrets in a config file and in .env.
 */
export function materializeDemo(base: string): DemoPaths {
  const project = join(base, 'howdunnit-sample');
  const oldLocation = join(base, 'old-laptop', 'howdunnit-sample');
  const otherProject = join(base, 'howdunnit-sample-v2');
  const claude = join(base, 'claude');
  const write = (p: string, s: string): void => {
    mkdirSync(dirname(p), { recursive: true });
    writeFileSync(p, s);
  };
  for (const [rel, text] of Object.entries(FILES)) write(join(project, rel), text);
  write(join(project, 'config', 'app.json'), JSON.stringify({ region: 'westeurope', apiKey: FAKE.configKey }, null, 2));
  write(join(project, '.env'), `WEBHOOK_SECRET=${FAKE.envSecret}\n`);
  write(join(otherProject, 'README.md'), '# Howdunnit Billing Sample v2\n');

  let n = 0;
  const rec = (cwd: string, day: string, o: Record<string, unknown>): string =>
    JSON.stringify({ cwd, timestamp: `2026-${day}T10:00:00Z`, uuid: `u${++n}`, ...o });
  const user = (cwd: string, day: string, text: string): string =>
    rec(cwd, day, { type: 'user', message: { content: text } });
  const say = (cwd: string, day: string, text: string): string =>
    rec(cwd, day, { type: 'assistant', message: { content: [{ type: 'text', text }] } });
  const bash = (
    cwd: string,
    day: string,
    id: string,
    command: string,
    description: string,
    result: string,
  ): string[] => [
    rec(cwd, day, {
      type: 'assistant',
      message: { content: [{ type: 'tool_use', id, name: 'Bash', input: { command, description } }] },
    }),
    rec(cwd, day, {
      type: 'user',
      message: { content: [{ type: 'tool_result', tool_use_id: id, content: result, is_error: false }] },
      toolUseResult: { stdout: result },
    }),
  ];
  const historyDir = (p: string): string => join(claude, 'projects', encodeProjectPath(p));
  const P = project;

  write(
    join(historyDir(P), 'main.jsonl'),
    [
      user(P, '03-02', 'Should we use Redis streams for the job queue?'),
      say(P, '03-02', 'Decision: use Redis streams for the job queue.'),
      ...bash(
        P,
        '03-10',
        't1',
        'python scripts/ship.py billing prod',
        'Deploy billing to production',
        'Deployed build 4512 to billing-prod',
      ),
      say(P, '04-05', 'Redis lost jobs on failover, so we replaced it: the job queue now uses Postgres SKIP LOCKED.'),
      rec(P, '04-06', {
        type: 'user',
        isCompactSummary: true,
        message: {
          content: 'Summary: the queue moved from Redis to Postgres SKIP LOCKED; deploys go through ship.py.',
        },
      }),
      rec(P, '04-06', {
        type: 'api-request-blob',
        message: { content: [{ type: 'text', text: 'DUPLICATE REQUEST BLOB' }] },
      }),
      rec(P, '04-06', { type: 'ai-title', aiTitle: 'Billing deploy and queue migration' }),
      rec(P, '04-06', { type: 'future-record-kind' }),
      '{"type":"user","cwd":"half-written',
    ].join('\n'),
  );
  write(
    join(historyDir(P), 'main', 'subagents', 'agent-a1.jsonl'),
    say(P, '04-07', 'Checked proration edge cases: leap years and mid-month cancellations.'),
  );
  write(
    join(historyDir(P), 'main', 'subagents', 'agent-a1.meta.json'),
    JSON.stringify({ agentType: 'general-purpose', description: 'Check proration edge cases' }),
  );
  write(
    join(historyDir(P), 'memory', 'MEMORY.md'),
    '# Memory\n\n- Billing runs on the 1st of each month.\n- Proration uses calendar days.\n',
  );
  write(
    join(historyDir(join(P, 'scripts')), 'scripts-session.jsonl'),
    bash(
      join(P, 'scripts'),
      '05-01',
      't2',
      'python ship.py --rollback',
      'Roll back billing',
      'Rolled back to build 4511',
    ).join('\n'),
  );
  write(
    join(historyDir(P), 'mixed.jsonl'),
    [user(P, '05-02', 'Start here'), user(otherProject, '05-02', 'MIXEDSESSION wandered into the v2 project')].join(
      '\n',
    ),
  );
  write(
    join(historyDir(P), 'old.jsonl'),
    say(oldLocation, '01-15', 'OLDLOCATION note: invoices were first generated by a cron job.'),
  );
  write(
    join(historyDir(otherProject), 'other.jsonl'),
    say(otherProject, '05-03', 'Flamingo ledger reconciliation runs nightly in v2.'),
  );
  return { base, project, claude, oldLocation, otherProject };
}
