import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import { Icon, Mark, type IconName } from '../../../../src/renderer/common/design/Icon';
import { Logo } from '../../../../src/renderer/common/design/Logo';

const HARD_CODED_COLOUR = /(fill|stroke)="#/;

const NAMES: IconName[] = [
  'mic',
  'mic-off',
  'speaker',
  'speaker-off',
  'settings',
  'more',
  'close',
  'back',
  'folder',
  'refresh',
  'copy',
  'chevron-down',
  'grip',
  'collapse',
  'expand',
  'eye-off',
  'sun',
  'moon',
  'stop',
  'external',
  'thumb-up',
  'thumb-down',
  'check',
];

const render = (el: React.ReactElement): string => renderToStaticMarkup(el);

describe('Icon', () => {
  it.each(NAMES)('%s draws something and takes its colour from the page, not from a literal', (name) => {
    const html = render(React.createElement(Icon, { name }));
    expect(html).toMatch(/<(path|rect|line|circle|polyline)\b/);
    expect(html).not.toMatch(HARD_CODED_COLOUR);
  });

  it('draws each icon differently', () => {
    const shapes = NAMES.map((name) => render(React.createElement(Icon, { name })));
    expect(new Set(shapes).size).toBe(NAMES.length);
  });

  it('is hidden from assistive tech without a title', () => {
    const html = render(React.createElement(Icon, { name: 'mic', size: 16 }));
    expect(html).toContain('aria-hidden="true"');
    expect(html).not.toContain('role=');
  });

  it('is named for assistive tech with a title', () => {
    const html = render(React.createElement(Icon, { name: 'mic', title: 'Microphone' }));
    expect(html).toContain('role="img"');
    expect(html).toContain('aria-label="Microphone"');
    expect(html).not.toContain('aria-hidden');
  });
});

describe('Mark', () => {
  it.each(['tick', 'cross'] as const)('%s is decorative and takes its colour from the stylesheet', (kind) => {
    const html = render(React.createElement(Mark, { kind }));
    expect(html).toContain('aria-hidden="true"');
    expect(html).toContain(`hd-mark--${kind}`);
    expect(html).not.toMatch(/\sstroke=/);
    expect(html).not.toMatch(HARD_CODED_COLOUR);
  });
});

describe('Logo', () => {
  it('is decorative and takes its colour from the stylesheet', () => {
    const html = render(React.createElement(Logo));
    expect(html).toMatch(/<svg[^>]*aria-hidden="true"/);
    expect(html).not.toMatch(HARD_CODED_COLOUR);
  });

  it('shows the product name as text when asked, so the name is readable', () => {
    expect(render(React.createElement(Logo, { wordmark: true }))).toContain('howdunnit');
  });
});
