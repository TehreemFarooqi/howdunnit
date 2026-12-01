/** Split text into pieces of at most `max` characters, preferring paragraph breaks, then line breaks, then spaces. */
export function chunkText(text: string, max = 2000): string[] {
  // A budget below one cannot make progress: a caller that computes it from other text must give the text a real budget.
  if (!(max >= 1)) throw new RangeError(`chunkText needs a budget of at least 1 character, got ${max}`);
  const out: string[] = [];
  let cur = '';
  for (const para of text.split(/\n{2,}/)) {
    if (cur && cur.length + para.length + 2 > max) {
      out.push(cur);
      cur = '';
    }
    if (para.length > max) {
      out.push(...splitLong(para, max));
      continue;
    }
    cur = cur ? `${cur}\n\n${para}` : para;
  }
  if (cur) out.push(cur);
  return out.filter((c) => c.trim().length > 0);
}

/** Cut at the last line break, else the last space, before `max`, so words and identifiers stay whole and searchable. Only an unbroken run longer than half a piece is cut mid-word. */
function splitLong(s: string, max: number): string[] {
  const out: string[] = [];
  let rest = s;
  while (rest.length > max) {
    const window = rest.slice(0, max + 1);
    let cut = window.lastIndexOf('\n');
    if (cut < max / 2) cut = window.lastIndexOf(' ');
    if (cut < max / 2) cut = max;
    out.push(rest.slice(0, cut));
    rest = rest.slice(cut).replace(/^\s+/, '');
  }
  if (rest) out.push(rest);
  return out;
}
