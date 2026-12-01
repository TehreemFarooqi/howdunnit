// The mechanical check behind "the notes are explained, not pasted": finds code in the text of the notes. A page is a programmer's explanation, so the
// real names of tables, files, jobs and settings written inline are ordinary and never counted; what is counted is code itself: a fenced
// code block, a span in code font, a function call written with its brackets, and an operator.

const MAX_MARK = 60;

const RULES: RegExp[] = [
  /`[^`\n]+`/g,
  // The plural forms word(s) and word(es) are ordinary language.
  /(?<![\w.])[A-Za-z_][\w.]*\((?!s\)|es\))/g,
  /===|!==|==|!=|=>|<=|>=|&&|\|\||::/g,
];

/** Pieces of code in a text of the notes: unique, in order, each at most 60 characters. Empty for a text with none. */
export function codeMarks(text: string): string[] {
  const out: string[] = [];
  const add = (m: string): void => {
    const c = m.slice(0, MAX_MARK);
    if (!out.includes(c)) out.push(c);
  };
  let fence: string | null = null;
  for (const line of text.split(/\r?\n/)) {
    if (fence) {
      if (line.trimStart().startsWith(fence)) fence = null;
      continue;
    }
    const f = /^\s*(```|~~~)/.exec(line);
    if (f) {
      fence = f[1];
      add('code block');
      continue;
    }
    if (/^#{1,6}\s/.test(line)) continue;
    let rest = line.replace(/https?:\/\/\S+/g, ' ');
    for (const re of RULES) {
      rest = rest.replace(re, (m) => {
        add(m);
        return ' ';
      });
    }
  }
  return out;
}
