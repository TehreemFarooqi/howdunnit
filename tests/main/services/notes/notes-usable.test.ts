import { describe, expect, it } from 'vitest';
import { Store } from '../../../../src/main/brain/index/store';
import { readConsent } from '../../../../src/main/services/notes/notes-usable';

// The agreement to send a project to an AI provider fails closed: only a record that is on and covers the history counts.
describe('the consent record as it is read', () => {
  const read = (raw: string | undefined) => {
    const s = new Store(':memory:');
    try {
      if (raw !== undefined) s.meta.set('notes-consent', raw);
      return readConsent(s);
    } finally {
      s.close();
    }
  };
  it.each([
    ['no record', undefined, null],
    ['an empty record', '', null],
    ['the record grantConsent writes', '{"on":true,"history":true}', { on: true }],
    ['a record that is off', '{"on":false,"history":false}', { on: false }],
    ['a record that is off and says nothing of history', '{"on":false}', { on: false }],
    [
      'a record with fields the app does not write',
      '{"on":true,"history":true,"provider":"anthropic","capUsd":5}',
      { on: true },
    ],
    ['an agreement that leaves the history out', '{"on":true,"history":false}', null],
    ['an agreement that does not say it covers the history', '{"on":true}', null],
    ['an agreement with other fields and no history', '{"on":true,"capUsd":5}', null],
    ['a history flag that is not a boolean', '{"on":true,"history":"yes"}', null],
    ['a record with no on flag', '{"history":true}', null],
    ['an on flag that is not a boolean', '{"on":"yes","history":true}', null],
    ['JSON that is not an object', 'null', null],
    ['damaged JSON', '{"on":true,"capUsd":', null],
  ] as const)('%s', (_name, raw, want) => expect(read(raw)).toEqual(want));
});
