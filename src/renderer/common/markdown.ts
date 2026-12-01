// Minimal streaming-safe markdown → HTML: fenced code blocks, inline code,
// bold. Closes a still-open trailing fence so streaming code renders as a
// block immediately instead of showing raw backticks until the close arrives.
// Pure string → string; unit-tested.

export function escapeHtml(s: string): string {
  return s.replace(
    /[&<>"']/g,
    (c) =>
      (({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }) as const)[
        c as '&' | '<' | '>' | '"' | "'"
      ],
  );
}

export function renderMarkdown(raw: string): string {
  const text = raw.replace(/\r\n/g, '\n');
  const fenceCount = (text.match(/```/g) ?? []).length;
  const normalized = fenceCount % 2 === 1 ? text + '\n```' : text;
  const parts = normalized.split(/(```[\s\S]*?```)/g);
  return parts
    .map((part) => {
      if (part.startsWith('```')) {
        const m = part.match(/^```(\w+)?\n?([\s\S]*?)```$/);
        const lang = m?.[1] ?? '';
        const code = m?.[2] ?? part.replace(/```/g, '');
        return `<pre><code class="lang-${lang}">${escapeHtml(code)}</code></pre>`;
      }
      return renderProse(part);
    })
    .join('');
}

function inline(s: string): string {
  return escapeHtml(s)
    .replace(/`([^`]+)`/g, '<code>$1</code>')
    .replace(/\*\*([^*]+)\*\*/g, '<strong>$1</strong>');
}

// A list line is a marker, one space, then text that starts with a visible character.
// A marker with no text yet (a line still being streamed), or with only spaces or
// zero-width characters after it, stays a plain line.
const FIRST = String.raw`[^\s\u200B-\u200F\u2060\uFEFF\u00AD]`;
const BULLET = new RegExp(`^[-*] (${FIRST}.*)$`);
const NUMBER = new RegExp(`^(\\d{1,9})\\. (${FIRST}.*)$`);

const isBlank = (line: string | undefined): boolean => line !== undefined && line.trim() === '';

// Plain text keeps its newlines (the container is white-space: pre-wrap). A list is a
// block: every newline before it stays as written, and after it exactly one goes (the
// last item's own line ending, which would show as a blank line); the rest stay.
// Items of one kind with exactly one blank line between them are one list, since models
// often write loose lists; two blank lines, or any other line, end it. No nesting:
// indented markers are plain text because the patterns are anchored at the start of
// the line. Inline spans are made per item and per run of plain lines, so a span does
// not cross a list line. The caller has already turned CRLF into LF.
function renderProse(part: string): string {
  const lines = part.split('\n');
  let out = '';
  let plain: string[] = [];
  let i = 0;
  while (i < lines.length) {
    const first = lines[i]!;
    const bullet = BULLET.exec(first);
    const number = bullet ? null : NUMBER.exec(first);
    if (!bullet && !number) {
      plain.push(first);
      i++;
      continue;
    }
    if (plain.length > 0) out += inline(plain.join('\n') + '\n');
    plain = [];
    const pattern = bullet ? BULLET : NUMBER;
    const tag = bullet ? 'ul' : 'ol';
    const start = number && number[1] !== '1' ? ` start="${Number(number[1])}"` : '';
    let items = '';
    while (i < lines.length) {
      let m = pattern.exec(lines[i]!);
      if (!m && isBlank(lines[i]) && i > 0 && pattern.test(lines[i + 1] ?? '') && pattern.test(lines[i - 1] ?? '')) {
        i++;
        m = pattern.exec(lines[i]!);
      }
      if (!m) break;
      items += `<li>${inline(bullet ? m[1]! : m[2]!)}</li>`;
      i++;
    }
    out += `<${tag} class="md-list"${start}>${items}</${tag}>`;
  }
  if (plain.length > 0) out += inline(plain.join('\n'));
  return out;
}
