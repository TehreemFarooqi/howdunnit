import { one } from './source';

// The arguments of a call and the values that stand in the code as they are.

/** How far a call's arguments are followed. */
const CALL_CHARS = 4000;

/** The arguments of a call whose bracket opens at `open`, split at the commas of its own level; null when it never closes. */
export function argsAt(text: string, open: number): { args: string[] | null; end: number } {
  const out: string[] = [];
  let current = '';
  let depth = 0;
  let quote = '';
  for (let i = open; i < text.length && i < open + CALL_CHARS; i++) {
    const c = text[i];
    if (quote) {
      current += c;
      if (c === '\\' && quote !== '`') current += text[++i] ?? '';
      else if (c === quote) quote = '';
    } else if (c === '"' || c === "'" || c === '`') {
      quote = c;
      current += c;
    } else if (c === '(' || c === '[' || c === '{') {
      if (++depth > 1) current += c;
    } else if (c === ')' || c === ']' || c === '}') {
      if (--depth === 0) {
        out.push(current.trim());
        return { args: out.filter(Boolean), end: i };
      }
      current += c;
    } else if (c === ',' && depth === 1) {
      out.push(current.trim());
      current = '';
    } else current += c;
  }
  return { args: null, end: open };
}

const QUOTED = /^[fFrRbBuU@$]?(["'`])([\s\S]*)\1$/;

/** What stands between the quotes of a text written out, or null for anything else. */
export function quoted(arg: string): { quote: string; body: string } | null {
  const m = QUOTED.exec(arg);
  return m ? { quote: m[1], body: m[2] } : null;
}

/** A value longer than this is not a number or a span of time written out. */
const PLAIN_CHARS = 300;
const PLAIN = /^(?:-?[\d_]+(\.\d+)?[LlFfuU]?|true|false|True|False|nil|null|None|\[\]|\{\}|\(\))$/;
const SPAN =
  // eslint-disable-next-line regexp/no-super-linear-backtracking -- Tried on at most 300 characters.
  /^(?:[\d_. ]+\*\s*(?:time\.\w+|[\d_. *]+)|time\.(?:Second|Minute|Hour)|\d+\.(?:seconds|minutes|hours|days|milliseconds)|(?:Duration|timedelta|TimeSpan)\w*[.(][\w.=(), ]*\)?)$/;
const SHORT_LIST = /^(?:\[\]\w+\{[^{}]*\}|\[[^[\]{}()]*\]|\([^()]*\))$/;
const NAMED_VALUE = /^(?:\.[a-z]\w+|[A-Z]\w+\.[A-Za-z]\w+)$/;

/**
 * A value that stands there as it is: text, a number, true or false, a list of these, a time such as `5 * time.Second`.
 * Anything worked out elsewhere gives null.
 */
export function literal(arg: string): string | null {
  let a = arg.trim();
  let end = a.length;
  while (end > 0 && a[end - 1] === ';') end--;
  a = a.slice(0, end).trim();
  const text = quoted(a);
  if (text && !text.body.replaceAll(`\\${text.quote}`, '').includes(text.quote))
    return text.body.includes('\n') ? null : `"${one(text.body, 90)}"`;
  if (a.length > PLAIN_CHARS) return null;
  if (PLAIN.test(a)) return a;
  if (SPAN.test(a)) return one(a, 60);
  if (a.length < 110 && SHORT_LIST.test(a) && /["\d]/.test(a)) return one(a, 110);
  return NAMED_VALUE.test(a) ? a : null;
}
