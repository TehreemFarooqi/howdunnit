const KEEP_LITERAL = new Set(['type', 'role', 'model', 'ttl', 'stream', 'strict', 'enabled', 'effort', 'max_tokens']);

/**
 * The structure of a request without its words: keys, nesting, and the literals a gateway checks. Two lists of names are literals
 * because they are field names, not prose: the `required` entries of a tool's schema (kept whole, in order, never merged), and `name`
 * where it names a tool (a tool definition, a `tool_use` block, `tool_choice`). Any other `name` could hold words and stays a string.
 */
export function shapeOf(value: unknown, key = '', namesATool = false): unknown {
  if (Array.isArray(value)) {
    if (key === 'required' && value.every((v) => typeof v === 'string')) return [...value];
    const shapes: unknown[] = [];
    const seen = new Set<string>();
    for (const item of value) {
      const s = shapeOf(item, key, namesATool);
      const k = JSON.stringify(s);
      if (!seen.has(k)) {
        seen.add(k);
        shapes.push(s);
      }
    }
    return shapes;
  }
  if (value && typeof value === 'object') {
    const here = value as Record<string, unknown>;
    const isToolUse = here.type === 'tool_use';
    return Object.fromEntries(
      Object.keys(here)
        .sort()
        .map((k) => {
          if (k === 'name' && typeof here[k] === 'string') return [k, namesATool || isToolUse ? here[k] : '<string>'];
          // The items of `tools` and the `tool_choice` object are the places a tool is named; nothing below them is.
          return [k, shapeOf(here[k], k, k === 'tools' || k === 'tool_choice')];
        }),
    );
  }
  if (typeof value === 'string') return KEEP_LITERAL.has(key) ? value : '<string>';
  if (typeof value === 'number') return KEEP_LITERAL.has(key) ? value : '<number>';
  return value;
}
