const KEEP_LITERAL = new Set(['type', 'role', 'model', 'ttl', 'stream', 'strict', 'enabled', 'effort', 'max_tokens']);

/** The structure of a request without its words: keys, nesting, and the literals a gateway checks. */
export function shapeOf(value: unknown, key = ''): unknown {
  if (Array.isArray(value)) {
    const shapes: unknown[] = [];
    const seen = new Set<string>();
    for (const item of value) {
      const s = shapeOf(item, key);
      const k = JSON.stringify(s);
      if (!seen.has(k)) {
        seen.add(k);
        shapes.push(s);
      }
    }
    return shapes;
  }
  if (value && typeof value === 'object') {
    return Object.fromEntries(
      Object.keys(value as object)
        .sort()
        .map((k) => [k, shapeOf((value as Record<string, unknown>)[k], k)]),
    );
  }
  if (typeof value === 'string') return KEEP_LITERAL.has(key) ? value : '<string>';
  if (typeof value === 'number') return KEEP_LITERAL.has(key) ? value : '<number>';
  return value;
}
