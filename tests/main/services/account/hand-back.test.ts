import { describe, expect, it } from 'vitest';
import { normalisePastedCode, parseHandBack } from '../../../../src/main/services/account/hand-back';

const code = 'A'.repeat(16) + '0123456789abcdef';
const state = 'abcdefghijklmnopqrstuv';

describe('the sign-in hand-back link', () => {
  it('accepts exactly howdunnit://signed-in with a code and a state', () => {
    expect(parseHandBack(`howdunnit://signed-in?code=${code}&state=${state}`)).toEqual({ code, state });
  });
  it.each([
    `https://signed-in?code=${code}&state=${state}`,
    `howdunnit://signed-out?code=${code}&state=${state}`,
    `howdunnit://signed-in/extra?code=${code}&state=${state}`,
    `howdunnit://signed-in?code=${code}`,
    `howdunnit://signed-in?code=${code.slice(1)}&state=${state}`,
    `howdunnit://signed-in?code=${code}&state=${state}&next=https://evil.test`,
    `howdunnit://signed-in?code=${code}&state=${state}#x`,
    `howdunnit://user@signed-in?code=${code}&state=${state}`,
    'not a url',
  ])('drops %s', (link) => {
    expect(parseHandBack(link)).toBeNull();
  });
});

describe('a pasted code', () => {
  it('is trimmed of whitespace and newlines', () => {
    expect(normalisePastedCode(`  ${code}\r\n`)).toBe(code);
  });
  it.each(['', 'short', `${code}x`, `${code.slice(0, 31)}-`, `code: ${code}`])('refuses %j', (t) => {
    expect(normalisePastedCode(t)).toBeNull();
  });
});
