import { describe, expect, it } from 'vitest';
import { componentsCss, tokensCss } from '../../scripts/design-tokens.mjs';

const fixture = {
  color: {
    themes: [{ id: 'dark' }, { id: 'light' }],
    tokens: [
      { name: 'ground', value: { dark: '#111111', light: '#eeeeee' } },
      { name: 'accent', value: '#c6de3e' },
      { name: 'focus', value: '{accent}' },
      { name: 'mark', value: { dark: '{accent}', light: '{ground}' } },
    ],
  },
  type: {
    families: { sans: '"Foo", sans-serif' },
    groups: [
      {
        name: 'Text',
        family: 'sans',
        styles: [
          {
            name: 'body',
            fontSize: '16px',
            lineHeight: 1.6,
            fontWeight: 400,
            letterSpacing: '0em',
            sample: 'x',
            usage: 'y',
          },
        ],
      },
    ],
  },
  shadow: { tokens: [{ name: 'shadow-print', value: { dark: '0 1px #000', light: '0 1px #fff' } }] },
  spacing: { tokens: [{ name: 'space-1', value: '4px' }] },
};

const blocks = (css: string): { dark: string; light: string } => {
  const light = css.indexOf(':root[data-theme="light"]');
  return { dark: css.slice(0, light), light: css.slice(light) };
};

describe('tokensCss', () => {
  const css = tokensCss(fixture);
  const { dark, light } = blocks(css);

  it('puts dark values on :root and only differing values in the light block', () => {
    expect(dark).toContain(':root {');
    expect(dark).toContain('color-scheme: dark;');
    expect(dark).toContain('--ground: #111111;');
    expect(light).toContain('color-scheme: light;');
    expect(light).toContain('--ground: #eeeeee;');
    expect(dark).toContain('--accent: #c6de3e;');
    expect(light).not.toContain('--accent:');
    expect(light).not.toContain('--focus:');
  });
  it('renders aliases as var()', () => {
    expect(dark).toContain('--focus: var(--accent);');
    expect(dark).toContain('--mark: var(--accent);');
    expect(light).toContain('--mark: var(--ground);');
  });
  it('handles themed shadows and plain families', () => {
    expect(dark).toContain('--shadow-print: 0 1px #000;');
    expect(light).toContain('--shadow-print: 0 1px #fff;');
    expect(dark).toContain('--space-1: 4px;');
    expect(light).not.toContain('--space-1');
  });
  it('emits font variables and type classes', () => {
    expect(dark).toContain('--font-sans: "Foo", sans-serif;');
    const body = /\.body \{([^}]*)\}/.exec(css)?.[1] ?? '';
    for (const decl of [
      'font-family: var(--font-sans);',
      'font-size: 16px;',
      'line-height: 1.6;',
      'font-weight: 400;',
      'letter-spacing: 0em;',
    ])
      expect(body, decl).toContain(decl);
    expect(css).not.toContain('sample');
  });
  it('throws naming the token on a missing alias target', () => {
    const bad = {
      ...fixture,
      color: { ...fixture.color, tokens: [{ name: 'a', value: '{nope}' }, ...fixture.color.tokens] },
    };
    expect(() => tokensCss(bad)).toThrow('tokens.json: a is an alias of nope, which does not exist');
  });
  it('throws naming the token when the first theme has no value', () => {
    const bad = { ...fixture, color: { ...fixture.color, tokens: [{ name: 'b', value: { light: '#fff' } }] } };
    expect(() => tokensCss(bad)).toThrow('tokens.json: b has no value for dark');
  });
  it('throws when a themed non-colour token has no value for the first theme', () => {
    const bad = { ...fixture, shadow: { tokens: [{ name: 'shadow-x', value: { light: '0 1px #fff' } }] } };
    expect(() => tokensCss(bad)).toThrow('tokens.json: shadow-x has no value for dark');
    expect(css).not.toContain('undefined');
  });
  it('throws on a bad token name', () => {
    const bad = { ...fixture, spacing: { tokens: [{ name: 'bad name;}', value: '1px' }] } };
    expect(() => tokensCss(bad)).toThrow(/bad name/);
  });
});

describe('componentsCss', () => {
  it('strips @import and keeps the rules', () => {
    const css = componentsCss('@import url("https://fonts.example/x");\n.a { color: red; }\n');
    expect(css).not.toContain('@import');
    expect(css).toContain('.a { color: red; }');
  });
  it.each(['@import url(foo.css);\n.a { color: red; }\n', '@import "foo.css";\n.a { color: red; }\n'])(
    'never leaves an @import in the output: %j',
    (input) => {
      let out: string | undefined;
      try {
        out = componentsCss(input);
      } catch (e) {
        expect((e as Error).message).toBe('bundle.css: an @import statement could not be removed');
      }
      if (out !== undefined) expect(out).not.toContain('@import');
    },
  );
  it('throws when an @import cannot be removed', () => {
    expect(() => componentsCss('@import "foo.css";\n.a { color: red; }\n')).toThrow(
      'bundle.css: an @import statement could not be removed',
    );
  });
  it('throws on a leftover URL', () => {
    expect(() => componentsCss('.a { background: url(https://x.test/a.png); }')).toThrow(/https?:/);
  });
});
