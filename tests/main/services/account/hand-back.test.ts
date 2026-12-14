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
    `howdunnit://SIGNED-IN?code=${code}&state=${state}`,
    `howdunnit:signed-in?code=${code}&state=${state}`,
    `howdunnit://signed-in?code=${code}&code=${code}&state=${state}`,
    `howdunnit://signed-in?code=${code}&state=${state}&state=${state}`,
    `howdunnit://signed-in?code=&state=${state}`,
    `howdunnit://signed-in?code=${code.slice(0, 31)}+&state=${state}`,
    `howdunnit://signed-in:80?code=${code}&state=${state}`,
    `howdunnit://signed-in\\?code=${code}&state=${state}`,
    `howdunnit://signed-in?code=${code}&state=${state}\n`,
    `howdunnit://signed-in?code=${code}&sta\tte=${state}`,
    `howdunnit://signed-in?code=${code}\u0000&state=${state}`,
    `howdunnit://signed-in?code=${code}&state=${state}\u007f`,
    `howdunnit://signed-in?code=${code}&state=${state}&${'a'.repeat(512)}`,
  ])('drops %j', (link) => {
    expect(parseHandBack(link)).toBeNull();
  });
});

describe('spellings the URL parser normalises', () => {
  it('accepts an upper-case scheme, which is the same scheme', () => {
    expect(parseHandBack(`HOWDUNNIT://signed-in?code=${code}&state=${state}`)).toEqual({ code, state });
  });
  it('accepts a percent-encoded value only as the value it decodes to', () => {
    expect(parseHandBack(`howdunnit://signed-in?code=%41${code.slice(1)}&state=${state}`)).toEqual({ code, state });
    expect(parseHandBack(`howdunnit://signed-in?code=${code}&state=%2F${state.slice(3)}`)).toBeNull();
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
