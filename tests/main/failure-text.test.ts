import { describe, expect, it } from 'vitest';
import { failureText } from '../../src/main/failure-text';

const text = (extra: object, message = 'C:\\Users\\me\\secret sk-key') =>
  failureText('The project was not removed', Object.assign(new Error(message), extra), 'project:remove');

describe('failureText', () => {
  it('says a different thing for each cause it can tell, and always what did not happen', () => {
    const said = [
      text({ code: 'ENOSPC' }),
      text({ errcode: 11 }),
      text({ errcode: 5 }),
      text({ code: 'EACCES' }),
      text({ code: 'ENOENT' }),
      text({}),
    ];
    expect(new Set(said).size).toBe(said.length);
    for (const s of said) expect(s.startsWith('The project was not removed')).toBe(true);
  });

  it('gives SQLite and the system the same words for the same cause, extended codes included', () => {
    expect(text({ errcode: 13 })).toBe(text({ code: 'ENOSPC' }));
    expect(text({ code: 'EBUSY' })).toBe(text({ errcode: 5 }));
    expect(text({ errcode: 5 | (2 << 8) })).toBe(text({ errcode: 5 }));
  });

  it('ends a cause it cannot tell with a code: where, and the error by name and code', () => {
    expect(text({ code: 'EIO' })).toMatch(/project:remove Error \(EIO\)\.$/);
    expect(failureText('X', 'a thrown string', 'ask')).toMatch(/ask string\.$/);
  });

  it('never carries the message, a name that is not a plain word, or a code that is not one', () => {
    for (const extra of [{}, { code: 'EACCES' }, { name: 'C:\\Users\\me' }, { code: 'sk-key secret' }])
      expect(text(extra)).not.toMatch(/Users|secret|sk-key/);
  });
});
