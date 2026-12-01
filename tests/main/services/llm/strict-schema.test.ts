/* eslint-disable @typescript-eslint/no-explicit-any -- the schema walked here is plain JSON */
import { describe, expect, it } from 'vitest';
import { strictJsonSchema } from '../../../../src/main/services/llm/strict-schema';

describe('strictJsonSchema', () => {
  it('closes every object and removes the keywords a strict tool schema cannot hold', () => {
    const out = strictJsonSchema({
      $schema: 'http://json-schema.org/draft-07/schema#',
      type: 'object',
      properties: {
        text: { type: 'string', minLength: 8, maxLength: 400, description: 'Plain text.' },
        list: {
          type: 'array',
          maxItems: 60,
          items: { type: 'object', properties: { n: { type: 'integer', minimum: 1, maximum: 9 } }, required: ['n'] },
        },
      },
      required: ['text', 'list'],
    }) as Record<string, any>;
    expect(out.$schema).toBeUndefined();
    expect(out.additionalProperties).toBe(false);
    expect(out.properties.text).toEqual({ type: 'string', description: 'Plain text.' });
    expect(out.properties.list.maxItems).toBeUndefined();
    expect(out.properties.list.items.additionalProperties).toBe(false);
    expect(out.properties.list.items.properties.n).toEqual({ type: 'integer' });
    expect(out.required).toEqual(['text', 'list']);
  });

  it('does not change the schema it is given', () => {
    const given = { type: 'object', properties: { a: { type: 'string', maxLength: 5 } } };
    strictJsonSchema(given);
    expect(given).toEqual({ type: 'object', properties: { a: { type: 'string', maxLength: 5 } } });
  });
});
