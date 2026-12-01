// The JSON schema of a strict tool. A tool declared strict has its input constrained to the schema by the provider, and the schema may
// not hold size or range keywords; they are removed here and stay in the tool's own validation (the zod schema), which still runs on
// every call. Every object is closed, because strict mode accepts no other properties.

const UNSUPPORTED = new Set([
  '$schema',
  'minLength',
  'maxLength',
  'minimum',
  'maximum',
  'exclusiveMinimum',
  'exclusiveMaximum',
  'multipleOf',
  'pattern',
  'minItems',
  'maxItems',
  'uniqueItems',
  'minProperties',
  'maxProperties',
  'format',
]);

export function strictJsonSchema(schema: unknown): unknown {
  if (Array.isArray(schema)) return schema.map(strictJsonSchema);
  if (schema === null || typeof schema !== 'object') return schema;
  const out: Record<string, unknown> = {};
  for (const [key, value] of Object.entries(schema as Record<string, unknown>)) {
    if (UNSUPPORTED.has(key)) continue;
    // Property names are data: only the schemas under `properties` are walked, not the names themselves.
    if (key === 'properties' && value !== null && typeof value === 'object') {
      out[key] = Object.fromEntries(
        Object.entries(value as Record<string, unknown>).map(([name, s]) => [name, strictJsonSchema(s)]),
      );
    } else {
      out[key] = strictJsonSchema(value);
    }
  }
  if (out.type === 'object' || out.properties !== undefined) out.additionalProperties = false;
  return out;
}
