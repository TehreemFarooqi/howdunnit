import { isWorkflow, listOf, mapOf } from './jobs';
import { lineWith, type Missed, type Row, type Source, row } from './source';
import { argsAt } from './values';
import { Decimal, filled, readYaml, written, type YamlMap, type YamlValue } from './yaml';

// What runs on a timer: recurrences in JSON, cron lines in YAML, dependency updates, and any settings file that names a rhythm.

const RECURRENCE = /"recurrence"\s*:\s*\{/gi;
const CRON = /^\s*(?:-\s*)?(cron|schedule)\s*:\s*["']?((?:[\d*/,-]+\s+){4}[\d*/,\-A-Za-z]+)["']?\s*(#.*)?$/;

const isObject = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null && !Array.isArray(v);

/** Text or a number as written, or nothing: an object in its place may not turn into text at all. */
const plain = (v: unknown): string | undefined =>
  typeof v === 'string' || typeof v === 'number' ? String(v) : undefined;

/** JSON on one line with a space after each comma and colon, as deep as a schedule goes. */
const spaced = (value: unknown, depth = 0): string => {
  if (depth > 20) return '...';
  if (Array.isArray(value)) return `[${value.map((v) => spaced(v, depth + 1)).join(', ')}]`;
  if (!isObject(value)) return JSON.stringify(value);
  const pairs = Object.entries(value).map(([k, v]) => `${JSON.stringify(k)}: ${spaced(v, depth + 1)}`);
  return `{${pairs.join(', ')}}`;
};

function recurrences(file: Source, rows: Row[]): void {
  for (const m of file.text.matchAll(RECURRENCE)) {
    const open = m.index + m[0].length - 1;
    const { end } = argsAt(file.text, open);
    let r: unknown;
    try {
      r = JSON.parse(file.text.slice(open, end + 1));
    } catch {
      continue;
    }
    if (!isObject(r)) continue;
    const frequency = plain(r.frequency);
    if (!frequency) continue;
    const every = plain(r.interval) ?? '1';
    const start = plain(r.startTime);
    const zone = plain(r.timeZone);
    const said =
      `Schedule in ${file.rel}: every ${every} ${frequency.toLowerCase()}${every === '1' ? '' : 's'}` +
      (start ? `, starting ${start}` : '') +
      (zone ? `, time zone ${zone}` : '') +
      (r.schedule ? `, at ${spaced(r.schedule)}` : '');
    rows.push(row({ kind: 'schedule', text: said, rel: file.rel, line: file.lineAt(m.index) }));
  }
}

function crons(file: Source, rows: Row[]): void {
  if (file.rel.includes('/workflows/') || isWorkflow(file.rel)) return;
  file.lines.forEach((line, i) => {
    const m = CRON.exec(line);
    if (m)
      rows.push(
        row({
          kind: 'schedule',
          text: `Schedule in ${file.rel}: cron ${m[2]} (UTC unless the system says otherwise)`,
          rel: file.rel,
          line: i + 1,
        }),
      );
  });
}

function dependabot(file: Source, rows: Row[], missed: Missed): void {
  if (file.text.length > TIMER_FILE_BYTES) {
    missed.add('schedule');
    return;
  }
  const documents = readYaml(file.text, () => missed.add('schedule'));
  const config = mapOf(documents?.length === 1 ? documents[0] : null);
  const together = mapOf(config.get('multi-ecosystem-groups'));
  const updates = listOf(config.get('updates'));
  if (updates.length > MOST_TIMERS) missed.add('schedule');
  for (const item of updates.slice(0, MOST_TIMERS)) {
    const update = mapOf(item);
    const many = update.get('directories');
    const folders = filled(many) ? listOf(many) : [update.get('directory') ?? null];
    const groups = mapOf(update.get('groups'));
    const group = update.get('multi-ecosystem-group');
    const own = update.get('schedule');
    const schedule = mapOf(filled(own) ? own : mapOf(together.get(group ?? null)).get('schedule'));
    const patterns = update.get('patterns');
    const list = (values: YamlValue[]): string =>
      values
        .slice(0, MOST_LISTED)
        .map((v) => written(v))
        .join(', ');
    let text =
      `Dependabot keeps ${written(update.get('package-ecosystem'))} packages in ${list(folders).slice(0, 160)} up to date` +
      (filled(schedule.get('interval')) ? `, ${written(schedule.get('interval'))}` : '') +
      (filled(schedule.get('day')) ? ` on ${written(schedule.get('day'))}` : '') +
      (filled(group) ? `, together with the other updates of the group ${written(group)}` : '') +
      (filled(patterns) ? `, packages matching ${list(listOf(patterns)).slice(0, 60)}` : '');
    if (groups.size) {
      const grouped = [...groups.values()]
        .slice(0, MOST_LISTED)
        .flatMap((v) => listOf(mapOf(v).get('patterns')).slice(0, MOST_LISTED));
      text += `, in one pull request per group (${list([...groups.keys()]).slice(0, 80)}: ${list(grouped).slice(0, 80)})`;
      text = text.replaceAll(': )', ')');
    }
    const at = file.text.indexOf(written(folders[0]));
    rows.push(row({ kind: 'schedule', text, rel: file.rel, line: at < 0 ? 1 : file.lineAt(at) }));
  }
}

export function schedules(files: readonly Source[], missed: Missed): Row[] {
  const rows: Row[] = [];
  for (const file of files) {
    if (file.suffix === '.json') recurrences(file, rows);
    if (file.suffix !== '.yml' && file.suffix !== '.yaml') continue;
    crons(file, rows);
    if (file.base === 'dependabot.yml' || file.base === 'dependabot.yaml') dependabot(file, rows, missed);
  }
  return rows;
}

const NAMES_WHEN =
  /^(cron|crons|cronexpression|schedule|scheduleinterval|schedule_interval|interval|frequency|recurrence|evaluationfrequency|windowsize|weekdays|times|timezone|localtimezoneid|triggerat\w*|hour|minute|dayofweek)$/i;
const SETS_A_RHYTHM =
  /^(cron|crons|cronexpression|schedule|scheduleinterval|schedule_interval|interval|frequency|recurrence|evaluationfrequency|weekdays|triggerat\w*)$/i;
const A_TIME =
  /^(P(T?\d+[HMDSW])+|\d+(\.\d+)?\s*(s|m|h|d|min|hours?|days?|weeks?|seconds?|minutes?)?|daily|weekly|monthly|hourly|cron|@\w+|[\d*/,-]+( [\d*/,\-A-Z?LW#]+){4,6}|(Mon|Tues|Wednes|Thurs|Fri|Satur|Sun)day)$/i;
const NOT_TIMERS =
  /(^|\/)(tests?|testdata|examples?|fixtures|node_modules|e2e\w*|package-lock\.json|grafana|dashboards?)(\/|$)|\.lock\b|-lock\./i;
const TIMER_FILE_BYTES = 400_000;
const WALK_NODES = 100_000;
/** More timers than a real settings file names: each one's line is looked for through the file. */
const MOST_TIMERS = 500;
/** As many entries of a list as the text made of it can show. */
const MOST_LISTED = 80;

const isScalar = (v: YamlValue): boolean =>
  (typeof v === 'string' || typeof v === 'number' || v instanceof Decimal) && written(v).length < 60;

interface Timer {
  path: string;
  name: string | null;
  keys: Array<[string, YamlValue]>;
}

/** Every object with a key that names a rhythm, with the names of what it stands in. */
function walk(value: YamlValue, path: string[], name: string | null, out: Timer[], budget: { left: number }): void {
  if (--budget.left < 0 || path.length > 60) return;
  if (Array.isArray(value)) {
    for (const x of value) walk(x, path, name, out, budget);
    return;
  }
  if (!(value instanceof Map)) return;
  const own = ['displayName', 'name', 'title', 'description']
    .map((k) => value.get(k) ?? null)
    .find((v) => isScalar(v) && !/^[$=[]/.test(written(v)));
  const called = own === undefined ? name : written(own);
  const keys: Array<[string, YamlValue]> = [];
  for (const [k, v] of value)
    if (NAMES_WHEN.test(written(k)) && (isScalar(v) || (Array.isArray(v) && v.length && v.every(isScalar))))
      keys.push([written(k), v]);
  if (keys.some(([k, v]) => SETS_A_RHYTHM.test(k) && (Array.isArray(v) ? v : [v]).some((x) => A_TIME.test(written(x)))))
    out.push({ path: path.slice(-4).join('.'), name: called, keys });
  for (const [k, v] of value) walk(v, [...path, written(k)], called, out, budget);
}

const fromJson = (value: unknown, depth = 0): YamlValue => {
  if (depth > 60) return null;
  if (Array.isArray(value)) return value.map((v) => fromJson(v, depth + 1));
  if (isObject(value)) return new Map(Object.entries(value).map(([k, v]) => [k, fromJson(v, depth + 1)])) as YamlMap;
  return value as YamlValue;
};

/** The timers any settings file names. `taken` are the files whose schedules are already listed. */
export function timers(files: readonly Source[], taken: ReadonlySet<string>, missed: Missed): Row[] {
  const rows: Row[] = [];
  for (const file of files) {
    const suffix = file.suffix.toLowerCase();
    if (!['.json', '.yml', '.yaml'].includes(suffix) && file.base !== '.schedules') continue;
    if (taken.has(file.rel) || NOT_TIMERS.test(file.rel) || file.rel.startsWith('.github/')) continue;
    if (file.text.length > TIMER_FILE_BYTES) {
      missed.add('schedule');
      continue;
    }
    let documents: YamlValue[] | null;
    if (/^\s*[{[]/.test(file.text)) {
      try {
        documents = [fromJson(JSON.parse(file.text))];
      } catch {
        continue;
      }
    } else documents = readYaml(file.text, () => missed.add('schedule'));
    const found: Timer[] = [];
    const budget = { left: WALK_NODES };
    for (const d of documents ?? []) walk(d, [], null, found, budget);
    if (budget.left < 0 || found.length > MOST_TIMERS) missed.add('schedule');
    for (const timer of found.slice(0, MOST_TIMERS)) {
      const [key, value] = timer.keys[0];
      const first = written(Array.isArray(value) ? value[0] : value);
      const said = timer.keys.map(
        ([k, v]) => `${k} ${Array.isArray(v) ? v.map((x) => written(x)).join(', ') : written(v)}`,
      );
      const text = `Timing in ${file.rel}${timer.name ? `, ${timer.name}` : ''}${timer.path ? ` (${timer.path})` : ''}: ${said.join(', ')}`;
      if (text.includes('healthcheck')) continue;
      rows.push(
        row({
          kind: 'schedule',
          text,
          rel: file.rel,
          line: lineWith(file, (l) => l.includes(key) && l.includes(first)),
        }),
      );
    }
  }
  return rows;
}
