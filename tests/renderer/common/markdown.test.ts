import { describe, it, expect } from 'vitest';
import { renderMarkdown, escapeHtml } from '../../../src/renderer/common/markdown';

describe('renderMarkdown', () => {
  it('renders fenced code blocks with language class', () => {
    const html = renderMarkdown('before\n```ts\nconst x = 1;\n```\nafter');
    expect(html).toContain('<pre><code class="lang-ts">const x = 1;\n</code></pre>');
    expect(html).toContain('before');
    expect(html).toContain('after');
  });

  it('closes an unbalanced trailing fence so streaming code renders immediately', () => {
    const html = renderMarkdown('answer:\n```py\nprint("hi")');
    expect(html).toContain('<pre><code class="lang-py">');
    expect(html).not.toContain('```');
  });

  it('escapes HTML in code and prose', () => {
    const html = renderMarkdown('a <script> tag and ```\n<b>code</b>\n```');
    expect(html).not.toContain('<script>');
    expect(html).toContain('&lt;script&gt;');
    expect(html).toContain('&lt;b&gt;code&lt;/b&gt;');
  });

  it('renders inline code and bold outside fences', () => {
    const html = renderMarkdown('use `npm i` and **really** mean it');
    expect(html).toContain('<code>npm i</code>');
    expect(html).toContain('<strong>really</strong>');
  });
});

describe('renderMarkdown lists', () => {
  const UL = (...items: string[]): string => `<ul class="md-list">${items.map((i) => `<li>${i}</li>`).join('')}</ul>`;

  it('turns a run of bullet lines into one ul, with no newline inside or beside it', () => {
    expect(renderMarkdown('- one\n- two\n* three')).toBe(UL('one', 'two', 'three'));
  });

  it('turns a numbered run into one ol', () => {
    expect(renderMarkdown('1. first\n2. second')).toBe('<ol class="md-list"><li>first</li><li>second</li></ol>');
  });

  it('keeps the start number of a numbered run that does not begin at 1', () => {
    expect(renderMarkdown('3. c\n4. d')).toBe('<ol class="md-list" start="3"><li>c</li><li>d</li></ol>');
  });

  describe('the newlines around a list: every one before it stays, one after it goes', () => {
    it('a list at the very start and the very end', () => {
      expect(renderMarkdown('- a')).toBe(UL('a'));
      expect(renderMarkdown('- a\n')).toBe(UL('a'));
      expect(renderMarkdown('- a\n\n')).toBe(UL('a') + '\n');
      expect(renderMarkdown('\n- a')).toBe('\n' + UL('a'));
    });
    it('text tight against the list on both sides draws no gap', () => {
      expect(renderMarkdown('Before\n- a\n- b\n- c\nAfter')).toBe('Before\n' + UL('a', 'b', 'c') + 'After');
    });
    it('a blank line the author wrote before or after the list stays one blank line', () => {
      expect(renderMarkdown('Before\n\n- a')).toBe('Before\n\n' + UL('a'));
      expect(renderMarkdown('- a\n\nAfter')).toBe(UL('a') + '\nAfter');
      expect(renderMarkdown('Before\n\n- a\n\nAfter')).toBe('Before\n\n' + UL('a') + '\nAfter');
    });
    it('a list closed by text and started again keeps the newline before the second list', () => {
      expect(renderMarkdown('- a\ntext\n- b')).toBe(UL('a') + 'text\n' + UL('b'));
      expect(renderMarkdown('- a\n1. b')).toBe(UL('a') + '<ol class="md-list"><li>b</li></ol>');
    });
    it('a list right after a fence', () => {
      expect(renderMarkdown('```\nx\n```\n- a\n- b')).toBe(
        '<pre><code class="lang-">x\n</code></pre>\n' + UL('a', 'b'),
      );
      expect(renderMarkdown('```\nx\n``` - a')).toBe('<pre><code class="lang-">x\n</code></pre> - a');
    });
  });

  describe('a loose list is one list', () => {
    it('items of one kind with exactly one blank line between them are one list, with no newline between the items', () => {
      expect(renderMarkdown('- a\n\n- b')).toBe(UL('a', 'b'));
      expect(renderMarkdown('- a\n\n- b\n- c\n\n* d')).toBe(UL('a', 'b', 'c', 'd'));
      expect(renderMarkdown('1. a\n\n2. b')).toBe('<ol class="md-list"><li>a</li><li>b</li></ol>');
    });
    it('two or more blank lines, or any other line, end the list', () => {
      expect(renderMarkdown('- a\n\n\n- b')).toBe(UL('a') + '\n\n' + UL('b'));
      expect(renderMarkdown('- a\ntext\n\n- b')).toBe(UL('a') + 'text\n\n' + UL('b'));
      expect(renderMarkdown('- a\n\n1. b')).toBe(UL('a') + '\n<ol class="md-list"><li>b</li></ol>');
    });
    it('a list then a blank line and a half-written marker keeps its form; the new item joins on its first word', () => {
      expect(renderMarkdown('- a\n\n-')).toBe(UL('a') + '\n-');
      expect(renderMarkdown('- a\n\n- ')).toBe(UL('a') + '\n- ');
      expect(renderMarkdown('- a\n\n- b')).toBe(UL('a', 'b'));
      expect(renderMarkdown('- a\n\n')).toBe(UL('a') + '\n');
      expect(renderMarkdown('- a\n')).toBe(UL('a'));
    });
  });

  it('leaves text without a list exactly as it was', () => {
    expect(renderMarkdown('one\ntwo\n\nthree')).toBe('one\ntwo\n\nthree');
  });

  it('renders inline code and bold inside an item', () => {
    expect(renderMarkdown('- use `npm i` and **really** go')).toBe(
      UL('use <code>npm i</code> and <strong>really</strong> go'),
    );
  });

  it('does not let bold or code run from one line into a list item: spans do not cross a list line', () => {
    expect(renderMarkdown('**x\n- y**')).toBe('**x\n' + UL('y**'));
    expect(renderMarkdown('- a**\nb**')).toBe(UL('a**') + 'b**');
  });

  it('keeps a marker with no text yet as a plain line', () => {
    for (const text of ['-', '- ', '*', '* ', '1.', '1. ', 'x\n- ', 'x\n1.']) {
      const html = renderMarkdown(text);
      expect(html, text).not.toMatch(/<(ul|ol|li)/);
      expect(html, text).toBe(text);
    }
  });

  it('does not flicker while a list item streams in: a half-written marker after a list is a plain line, then joins it', () => {
    expect(renderMarkdown('- a\n-')).toBe(UL('a') + '-');
    expect(renderMarkdown('- a\n- ')).toBe(UL('a') + '- ');
    expect(renderMarkdown('- a\n- b')).toBe(UL('a', 'b'));
  });

  it('a zero-width character after the marker is not the first character of an item', () => {
    for (const z of ['\u200b', '\u200c', '\u200d', '\ufeff']) {
      for (const text of [`- ${z}`, `- ${z}${z} `, `* ${z}`, `1. ${z}`, `- a\n- ${z}`]) {
        expect(renderMarkdown(text), JSON.stringify(text)).not.toMatch(/<li>(\u200b|\u200c|\u200d|\ufeff)/);
      }
      expect(renderMarkdown(`- ${z}`)).toBe(`- ${z}`);
      expect(renderMarkdown(`- a\n- ${z}`)).toBe(UL('a') + `- ${z}`);
    }
  });

  describe('line endings', () => {
    it('a CRLF list is a list', () => {
      expect(renderMarkdown('- a\r\n- b\r\n')).toBe(UL('a', 'b'));
      expect(renderMarkdown('Before\r\n\r\n1. a\r\n\r\n2. b\r\nAfter')).toBe(
        'Before\n\n<ol class="md-list"><li>a</li><li>b</li></ol>After',
      );
    });
    it('text with no list renders the same as its LF form', () => {
      const lf = 'one **two**\n\n```ts\nx\n```\nthree `four`\n';
      expect(renderMarkdown(lf.replace(/\n/g, '\r\n'))).toBe(renderMarkdown(lf));
    });
  });

  it('leaves markers inside a fenced code block as code', () => {
    const html = renderMarkdown('```\n- a\n- b\n1. c\n```');
    expect(html).toBe('<pre><code class="lang-">- a\n- b\n1. c\n</code></pre>');
    expect(renderMarkdown('```\n- a')).not.toMatch(/<li>/);
  });

  it('escapes an item that holds a script tag', () => {
    const html = renderMarkdown('- <script>alert(1)</script>');
    expect(html).toBe(UL('&lt;script&gt;alert(1)&lt;/script&gt;'));
  });

  it('does not take bold at the start of a line for a list', () => {
    expect(renderMarkdown('**bold** text')).toBe('<strong>bold</strong> text');
    expect(renderMarkdown('*italic* x')).toBe('*italic* x');
  });

  it('treats indented markers as plain text', () => {
    expect(renderMarkdown('  - a\n\t- b')).toBe('  - a\n\t- b');
  });

  it('needs a single space and then text after the marker', () => {
    expect(renderMarkdown('-a\n-  b\n1.a')).toBe('-a\n-  b\n1.a');
  });
});
describe('escapeHtml', () => {
  it('escapes all five specials', () => {
    expect(escapeHtml(`&<>"'`)).toBe('&amp;&lt;&gt;&quot;&#39;');
  });
});

describe('renderMarkdown with hostile model output', () => {
  const hostile = [
    '<img src=x onerror=alert(1)>',
    '<script>alert(1)</script>',
    '[click](javascript:alert(1))',
    '![x](http://evil.example/a.png)',
    '<a href="file:///C:/Windows/win.ini">open</a>',
    '"><svg onload=alert(1)>',
  ];
  // The renderer emits only these tags; once they are removed, any "<" left would be a live tag.
  const stripAllowed = (html: string): string =>
    html.replace(
      /<code class="lang-\w*">|<(?:ul|ol) class="md-list"(?: start="\d+")?>|<\/?(code|pre|strong|ul|ol|li)>/g,
      '',
    );
  it('never leaves a live tag: after removing the tags the renderer emits, no "<" remains', () => {
    for (const text of hostile) {
      const html = renderMarkdown(text);
      expect(stripAllowed(renderMarkdown(`- ${text}\n1. ${text}`)), text).not.toContain('<');
      expect(stripAllowed(html), text).not.toContain('<');
      if (text.includes('<')) expect(html, text).toContain('&lt;');
    }
  });
  it('escapes inside a fence too', () => {
    const html = renderMarkdown('```\n<img src=x onerror=alert(1)>\n```');
    expect(stripAllowed(html)).not.toContain('<');
    expect(html).toContain('&lt;img');
  });
});
