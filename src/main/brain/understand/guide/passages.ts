// Cuts a chapter of the guide into passages that can be read alone: each carries its chapter and the nearest heading, a list
// never loses the line that says what it lists, and passages are kept to about 900 characters.

export interface Cut {
  head: string;
  text: string;
}

const NL = '\n';
const ITEM = /^\s*(?:[-*]|\d+[.)])\s+/;
/** The most of a chapter that is cut; a stored chapter is far shorter. */
const CHAPTER_CHARS = 100_000;

const boldLead = (s: string): string => (/^\*\*([^*]{3,90}?)[.:]?\*\*/.exec(s.trim())?.[1] ?? '').trim();

/** The items of a list, each with the lines that belong to it. */
function itemsOf(block: string): string[] {
  const out: string[][] = [];
  for (const l of block.split(NL))
    if ((ITEM.test(l) && !/^\s{2,}/.test(l)) || !out.length) out.push([l]);
    else out[out.length - 1].push(l);
  return out.map((lines) => lines.join(NL));
}

const sentences = (s: string): string[] => s.split(/(?<=[.!?](?:\*\*|`|\))?)\s+(?=[A-Z`*(])/);

/** Neighbours put together up to `max` characters; one that is longer alone stays as it is. */
function fill(list: string[], max: number, by: string): string[] {
  const out: string[] = [];
  for (const x of list)
    if (out.length && out[out.length - 1].length + x.length + by.length <= max) out[out.length - 1] += by + x;
    else out.push(x);
  return out;
}

/** What stands between blank lines. */
function blocksOf(body: string): string[] {
  const out: string[] = [];
  let lines: string[] = [];
  for (const line of [...body.split(NL), '']) {
    if (line.trim() !== '') lines.push(line);
    else if (lines.length) {
      out.push(lines.join(NL).trim());
      lines = [];
    }
  }
  return out;
}

export function cutChapter(chapter: string, body: string, max = 700, most = 900): Cut[] {
  const out: Cut[] = [];
  let heading = '';
  let lead = '';
  let text = '';
  let at = '';
  const head = (h: string): string => (h && h.toLowerCase() !== chapter.toLowerCase() ? `${chapter} > ${h}` : chapter);
  const flush = (): void => {
    if (text) out.push({ head: head(at), text });
    text = '';
  };
  const add = (x: string): void => {
    if (text && (text.length + x.length > max || at !== heading)) flush();
    if (!text) at = heading;
    text += (text ? NL + NL : '') + x;
  };
  /** A heading without the chapter's name in front of it. */
  const own = (h: string): string => {
    if (!h.startsWith(chapter)) return h;
    const rest = h.slice(chapter.length).trimStart();
    return rest.startsWith('>') ? rest.slice(1).trim() : h;
  };
  for (const b of blocksOf(body.slice(0, CHAPTER_CHARS))) {
    if (/^#{1,2} /.test(b)) continue;
    // An entry with a heading of its own is one passage: two subjects never share one.
    if (/^#{3,6} /.test(b)) {
      flush();
      const l = b.split(NL);
      heading = own(l[0].replace(/^#+\s*/, '')).trim();
      lead = '';
      const more = l.slice(1).join(NL).trim();
      if (!more) continue;
      if (more.length <= most * 1.5) add(more);
      else
        for (const x of fill(more.split(NL), max, NL)) {
          flush();
          add(x);
        }
      continue;
    }
    if (/^\*\*[^*]+\*\*:?$/.test(b)) {
      flush();
      heading = b.replace(/\*\*|:$/g, '').trim();
      lead = '';
      continue;
    }
    const lines = b.split(NL);
    const list = ITEM.test(lines[0]);
    const mixed = !list && lines.slice(1).some((l) => ITEM.test(l));
    const say = list ? lead : mixed ? lines[0] : '';
    if (b.length <= max) add(list && lead && !text.includes(lead) ? `${lead}${NL}${b}` : b);
    else if (list || mixed) {
      const items = itemsOf(b);
      const first = mixed ? items.shift()! : '';
      fill(items, max - Math.min(160, (first || say).length), NL).forEach((x, i) => {
        if (i > 0 || text.length + x.length > max) flush();
        const l = first || (say && !text.includes(say) ? say : '');
        add(l ? `${l.length > 200 && i > 0 ? `${boldLead(l) || l.slice(0, 120)}:` : l}${NL}${x}` : x);
      });
    } else if (b.length <= most) add(b);
    else {
      const bold = boldLead(b);
      fill(sentences(b), max, ' ').forEach((x, i) => {
        if (i > 0) flush();
        add(i > 0 && bold ? `${bold}, continued. ${x}` : x);
      });
    }
    // What the next list belongs to: a line that ends with a colon, or the bold words a paragraph starts with.
    if (!list) lead = b.endsWith(':') ? lines[lines.length - 1].slice(-200) : boldLead(b) ? `${boldLead(b)}:` : '';
  }
  flush();
  return out;
}
