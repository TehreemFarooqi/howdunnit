import { joinedOnce, lineIndex, one, type Missed, type Row, type Source, row, FACT_CHARS } from './source';
import { filled, readYaml, written, type YamlMap, type YamlValue } from './yaml';

// Automated jobs (GitHub workflows): what starts each one, what it runs on and what it runs.

export const isWorkflow = (rel: string): boolean => /(^|\/)\.github\/workflows\//.test(rel);

export const mapOf = (value: YamlValue | undefined): YamlMap => (value instanceof Map ? value : new Map());
export const listOf = (value: YamlValue | undefined): YamlValue[] => (Array.isArray(value) ? value : []);
const several = (value: YamlValue | undefined): string =>
  listOf(value)
    .map((v) => written(v))
    .join(', ');

/** Lines of a step that only say something or set the shell up. */
const HOUSEKEEPING =
  /^(?:(?:echo|set|if|fi|else|then|done|for|cd|exit|export|mkdir|git config|sudo apt|\}|\w+=)\b|\w+=)/;
const SYNTAX_ONLY = /^(?:"[^"]*"|\)|;;|\S+\))$/;

function triggers(on: YamlValue): string[] {
  const entries: Array<[YamlValue, YamlValue]> =
    on instanceof Map ? [...on] : (Array.isArray(on) ? on : [on]).map((name) => [name, null]);
  return entries.flatMap(([name, value]) => {
    if (name === 'schedule')
      return [
        `on a timer (${listOf(value)
          .map((v) => written(mapOf(v).get('cron') ?? ''))
          .join(', ')} UTC)`,
      ];
    if (name === 'push') {
      const branches = mapOf(value).get('branches');
      const tags = mapOf(value).get('tags');
      return [
        `on pushes${filled(branches) ? ` to ${several(branches)}` : ''}${filled(tags) ? ` of tags ${several(tags)}` : ''}`,
      ];
    }
    if (name === 'pull_request' || name === 'pull_request_target') return ['on pull requests'];
    if (name === 'workflow_dispatch') return ['by hand'];
    if (name === 'workflow_call') return ['when another workflow calls it'];
    return filled(name) ? [`on ${written(name).replaceAll('_', ' ')}`] : [];
  });
}

function commands(steps: YamlValue[]): string[] {
  const out: string[] = [];
  for (const step of steps) {
    const run = mapOf(step).get('run');
    if (!filled(run)) continue;
    for (const raw of written(run).split('\n')) {
      const line = raw.trim();
      if (line && !line.startsWith('#') && !SYNTAX_ONLY.test(line) && !HOUSEKEEPING.test(line))
        out.push(one(line, 110));
    }
  }
  return joinedOnce(out);
}

/** The key of a line that is set in and reads `key:`. */
function setInKey(line: string): string[] {
  const t = line.trimStart();
  const colon = t.indexOf(':');
  return t.length < line.length && colon > 0 ? [t.slice(0, colon).trimEnd()] : [];
}

function job(file: Source, keys: Map<string, number[]>, id: YamlValue, body: YamlMap, when: string): Row {
  const name = written(id);
  const matrix = mapOf(mapOf(body.get('strategy')).get('matrix'));
  const on = body.get('runs-on');
  let runsOn = on instanceof Map ? 'a chosen group of machines' : written(on ?? '');
  const key = /matrix\.([\w-]+)/.exec(runsOn)?.[1];
  if (key !== undefined) {
    const own = matrix.get(key);
    const values = filled(own) ? own : listOf(matrix.get('include')).map((x) => mapOf(x).get(key) ?? null);
    if (Array.isArray(values) && values.length)
      runsOn = values
        .filter(filled)
        .map((v) => written(v))
        .join(', ');
  }
  const each = [...matrix].flatMap(([k, v]) =>
    Array.isArray(v) && k !== 'include' && k !== 'exclude' && k !== key && v.every((x) => !(x instanceof Map))
      ? [`${written(k)} ${several(v)}`]
      : [],
  );
  const steps = listOf(body.get('steps'));
  const runs = commands(steps);
  const calls = body.get('uses');
  const only = body.get('if');
  const actions = joinedOnce(
    steps.flatMap((s) => {
      const uses = mapOf(s).get('uses');
      return filled(uses) ? [written(uses).split('@')[0]] : [];
    }),
  );
  const title = body.get('name');
  const text =
    `Automated job ${filled(title) ? written(title) : name} (${file.rel}), ${when || 'no trigger found'}` +
    (runsOn ? `; runs on ${runsOn}` : '') +
    (each.length ? `; once for each ${each.join('; ')}` : '') +
    (filled(only) ? `; only if ${one(written(only), 90)}` : '') +
    (filled(calls) ? `; calls ${written(calls)}` : '') +
    (runs.length
      ? `; its commands: ${runs.join(' | ')}`
      : filled(calls)
        ? ''
        : `; it only uses ready-made actions: ${actions.join(', ')}`);
  return row({ kind: 'job', text, rel: file.rel, line: (keys.get(name)?.[0] ?? 0) + 1 });
}

/** More jobs than a real workflow holds. */
const MOST_JOBS = 300;

export function jobs(files: readonly Source[], missed: Missed): Row[] {
  const rows: Row[] = [];
  for (const file of files) {
    if (!['.yml', '.yaml'].includes(file.suffix) || !isWorkflow(file.rel)) continue;
    const documents = readYaml(file.text, () => missed.add('job'));
    if (documents?.length !== 1 || !(documents[0] instanceof Map)) continue;
    const workflow = documents[0];
    // It goes into the row of every job of the file.
    const when = one(triggers(workflow.get('on') ?? null).join(', '), FACT_CHARS);
    const all = [...mapOf(workflow.get('jobs'))];
    if (all.length > MOST_JOBS) missed.add('job');
    const keys = lineIndex(file.lines, setInKey);
    for (const [id, body] of all.slice(0, MOST_JOBS))
      if (body instanceof Map) rows.push(job(file, keys, id, body, when));
  }
  return rows;
}
