import { describe, expect, it } from 'vitest';
import tokens from '../../../design-system/tokens.json';
import { titleBarColors } from '../../../src/main/windows/secure-window';

/** A colour token of the design system for one theme. */
const colour = (name: string, theme: 'dark' | 'light'): string => {
  const token = tokens.color.tokens.find((t) => t.name === name)?.value as Record<string, string> | undefined;
  if (!token?.[theme]) throw new Error(`design-system/tokens.json has no ${name} for ${theme}`);
  return token[theme];
};

describe('titleBarColors', () => {
  it('draw the caption buttons in the --ground and --ink of the design system, per theme', () => {
    expect(titleBarColors('dark', true)).toEqual({
      color: colour('ground', 'dark'),
      symbolColor: colour('ink', 'dark'),
    });
    expect(titleBarColors('light', true)).toEqual({
      color: colour('ground', 'light'),
      symbolColor: colour('ink', 'light'),
    });
  });

  it('follow the system theme when the setting is system', () => {
    expect(titleBarColors('system', true)).toEqual(titleBarColors('dark', true));
    expect(titleBarColors('system', false)).toEqual(titleBarColors('light', true));
  });
});
