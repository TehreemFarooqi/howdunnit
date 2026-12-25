import { createHash } from 'node:crypto';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { servicesNamedIn } from '../../../helpers/account-wording';
import {
  cleanProjectName,
  disclosure,
  prepareDisclosure,
  providerFingerprint,
  addressIsThisPc,
  remoteHost,
  ACCOUNT_BILLER,
  PREPARE_FIRST,
  type DisclosureInfo,
} from '../../../../src/main/services/project/consent-text';

// The disclosure is the privacy contract of docs/privacy-and-consent.md: where the data goes, whether that is this PC or a cloud
// provider, and what it costs. These tests check that each destination and each distinction is present, not how it is worded.

const known: DisclosureInfo = { providerId: 'anthropic', providerName: 'Anthropic', pricing: 'known' };
const ollama = (endpoint?: string): DisclosureInfo => ({
  ...known,
  providerId: 'ollama',
  providerName: 'Ollama',
  pricing: 'free',
  ...(endpoint === undefined ? {} : { endpoint }),
});
const all = (i: DisclosureInfo): string => {
  const d = disclosure(i);
  return [...d.lines, ...d.summary, d.estimate.lead, ...d.estimate.items, d.estimate.note].join('\n');
};
const PROVIDERS: DisclosureInfo[] = [
  known,
  { providerId: 'openai', providerName: 'OpenAI', pricing: 'known' },
  { providerId: 'gemini', providerName: 'Google (Gemini)', pricing: 'known' },
  { providerId: 'openai-compatible', providerName: 'Acme Gateway', pricing: 'unknown' },
  ollama(),
];

describe('where the data goes', () => {
  it('keeps the agreement fingerprint to the provider, the model and the endpoint, so new wording asks for no new consent', () => {
    const expected = createHash('sha256')
      .update(JSON.stringify(['anthropic', 'claude-x', '']))
      .digest('hex')
      .slice(0, 16);
    expect(providerFingerprint({ providerId: 'anthropic', model: 'claude-x' })).toBe(expected);
    // An agreement on record before Cursor was named still counts: the sheet does not ask again.
    const sheet = prepareDisclosure({
      ...known,
      projectName: 'p',
      fingerprint: expected,
      notes: { consent: { on: true }, blocked: null },
    });
    expect(sheet.hasConsent).toBe(true);
    expect(sheet.fingerprint).toBe(expected);
  });
  it.each(PROVIDERS)('names the provider $providerName as the destination of the code and the history', (info) => {
    const d = disclosure(info);
    expect(d.summary[1]).toContain(info.providerName);
    // The lines that say what is sent, once while it is written and again with each question, name the provider.
    expect(d.lines.filter((l) => l.includes(info.providerName)).length).toBeGreaterThanOrEqual(3);
  });

  it('says the folder is read on this PC and that redacted code and the Claude Code history are what leaves', () => {
    const d = disclosure(known);
    expect(d.lines[0]).toMatch(/on this PC/);
    expect(d.summary[0]).toMatch(/on this PC/);
    const t = all(known);
    expect(t).toMatch(/redacted/);
    expect(t).toMatch(/history/);
    expect(t).toMatch(/secrets? .*removed|Secret removal/i);
  });

  it('says a change of provider is followed without asking again, because the agreement names no provider', () => {
    expect(disclosure(known).lines.join('\n')).toMatch(/without asking again/);
  });

  it('offers no choice that keeps everything on this PC when the provider is a cloud one', () => {
    expect(all(known)).not.toMatch(/keep everything on this PC|Read the code only/);
  });

  it('a hosted endpoint with unknown prices still says the data is sent, in the summary and in the lines', () => {
    const d = disclosure({ ...known, providerId: 'openai-compatible', providerName: 'X', pricing: 'unknown' });
    expect(d.summary[1]).toMatch(/\bSent\b.*\bX\b/);
    expect(d.lines.filter((l) => /\bsent\b.*\bX\b/.test(l)).length).toBeGreaterThanOrEqual(2);
  });

  it('no line claims that everything stays on this PC when a cloud provider is chosen', () => {
    for (const info of PROVIDERS.filter((p) => p.providerId !== 'ollama')) {
      expect(all(info), info.providerName).not.toMatch(
        /everything.*(stays?|kept|remains?) on this PC|nothing (is sent|leaves)\b(?!.*while it is written)/i,
      );
    }
  });

  it('says that redacted lines of code and settings go with a question, to whichever provider it goes to', () => {
    for (const info of PROVIDERS) {
      const line = disclosure(info).lines.find((l) => /each question/i.test(l));
      expect(line, info.providerName).toMatch(/redacted lines of the project's code and settings/);
    }
  });

  it('prepareDisclosure on a Mac says this Mac', () => {
    const saved = Object.getOwnPropertyDescriptor(process, 'platform');
    Object.defineProperty(process, 'platform', { configurable: true, value: 'darwin' });
    try {
      const d = prepareDisclosure({
        projectName: 'a',
        providerId: 'anthropic',
        providerName: 'Anthropic',
        pricing: 'known',
        fingerprint: 'abcd1234abcd1234',
        notes: { consent: null, blocked: null },
      });
      const text = [...d.summary, ...d.lines].join('\n');
      expect(text).toMatch(/this Mac/);
      expect(text).not.toMatch(/this PC/);
    } finally {
      if (saved) Object.defineProperty(process, 'platform', saved);
    }
  });

  it('prepareDisclosure carries the summary and a fingerprint that holds no key', () => {
    const d = prepareDisclosure({
      projectName: 'a',
      providerId: 'anthropic',
      providerName: 'Anthropic',
      pricing: 'known',
      fingerprint: 'abcd1234abcd1234',
      notes: { consent: null, blocked: null },
    });
    expect(d.summary).toHaveLength(4);
    expect(d.summary[1]).toContain('Anthropic');
    expect(d.fingerprint).toBe('abcd1234abcd1234');
  });
});

describe('providerFingerprint', () => {
  const base = { providerId: 'openai-compatible', model: 'm1', baseURL: 'http://x.test/v1' };
  it('is a short hex string and the same for the same inputs', () => {
    expect(providerFingerprint(base)).toMatch(/^[0-9a-f]{16}$/);
    expect(providerFingerprint(base)).toBe(providerFingerprint({ ...base }));
  });
  it('changes with the provider, the model and the endpoint', () => {
    const f = providerFingerprint(base);
    expect(providerFingerprint({ ...base, providerId: 'ollama' })).not.toBe(f);
    expect(providerFingerprint({ ...base, model: 'm2' })).not.toBe(f);
    expect(providerFingerprint({ ...base, baseURL: 'http://y.test/v1' })).not.toBe(f);
    expect(providerFingerprint({ providerId: 'anthropic', model: 'm1' })).not.toBe(
      providerFingerprint({ providerId: 'anthropic', model: 'm1', baseURL: 'http://y.test' }),
    );
  });
  it('takes one object with no key field, and shows none of its inputs', () => {
    expect(providerFingerprint.length).toBe(1);
    const f = providerFingerprint(base);
    for (const part of [base.providerId, base.model, base.baseURL]) expect(f).not.toContain(part);
  });
});

describe('what the disclosure says a build costs', () => {
  it('gives no dollar figure in advance: the cost follows the features, which are not known until the map is made', () => {
    for (const info of PROVIDERS) expect(JSON.stringify(disclosure(info).estimate)).not.toContain('$');
  });
  it('does not say the card shows the spend: no such control exists', () => {
    for (const info of PROVIDERS) {
      const cost = disclosure(info).estimate.items[0];
      expect(cost).not.toMatch(/\bcard\b/i);
      expect(cost).not.toMatch(/shows? the spend|no spend/i);
    }
  });
  it('names the one who bills for a priced provider, without the bracketed part of its name', () => {
    expect(disclosure(known).estimate.items[0]).toContain('Anthropic');
    expect(disclosure({ ...known, providerName: 'Anthropic (Claude)' }).estimate.items[0]).not.toContain('(Claude)');
    expect(
      disclosure({ providerId: 'gemini', providerName: 'Google (Gemini)', pricing: 'known' }).estimate.items[0],
    ).toContain('Google');
    expect(
      disclosure({ providerId: 'gemini', providerName: 'Google (Gemini)', pricing: 'known' }).estimate.items[0],
    ).not.toContain('(Gemini)');
  });
  it('a local model is said to cost nothing, an endpoint with unknown prices to show no spend', () => {
    expect(disclosure(ollama()).estimate.items[0]).toMatch(/none/i);
    expect(
      disclosure({ ...known, providerId: 'openai-compatible', providerName: 'X', pricing: 'unknown' }).estimate
        .items[0],
    ).toMatch(/unknown/i);
  });
  it('every estimate gives a cost line and a time line', () => {
    for (const info of PROVIDERS) expect(disclosure(info).estimate.items).toHaveLength(2);
  });
  it('names no cap or share of a cap, because a build has none (threat-model row T15)', () => {
    for (const info of PROVIDERS) expect(all(info)).not.toMatch(/\bcap\b|percent/i);
  });
});

describe('cleanProjectName', () => {
  it('cleans control characters and cuts a long name', () => {
    const s = cleanProjectName(`a\nb\u0000${'x'.repeat(300)}`);
    expect(s).not.toMatch(/\p{Cc}/u);
    expect(s.length).toBeLessThanOrEqual(80);
    expect(cleanProjectName('   ')).toBe('this project');
  });
});

describe('"on this PC" only when the model really runs on this PC', () => {
  const texts = (i: DisclosureInfo): string[] => [
    disclosure(i).summary[1],
    disclosure(i).summary[2],
    disclosure(i).estimate.items[0],
  ];

  it('with the setting empty (the default address) or at localhost, 127.0.0.1 or [::1], says the model runs on this PC', () => {
    for (const e of [
      undefined,
      '',
      '  ',
      'http://localhost:11434',
      'http://127.0.0.1:11434',
      'http://[::1]:11434',
      'http://LOCALHOST:11434/',
    ]) {
      const [sent, kept, cost] = texts(ollama(e));
      expect(sent, String(e)).toContain('on this PC');
      expect(kept, String(e)).toContain('local model');
      expect(cost, String(e)).toContain('on this PC');
    }
  });
  it('at another machine, names the address and never says "on this PC" for where the model runs', () => {
    const d = disclosure(ollama('http://192.168.1.20:11434'));
    expect(d.summary[1]).toContain('192.168.1.20:11434');
    expect(d.summary[1]).not.toContain('on this PC');
    expect(d.summary[2]).toContain('that address');
    expect(d.summary[2]).not.toContain('local model');
    expect(d.estimate.items[0]).toContain('192.168.1.20:11434');
    expect(d.estimate.items[0]).not.toContain('on this PC');
  });
  it('shows only the host and port: no user name, password, path or query', () => {
    const d = disclosure(ollama('http://me:hunter2@models.example.com:8080/v1/x?token=abc#frag'));
    const t = JSON.stringify(d);
    expect(d.summary[1]).toContain('models.example.com:8080');
    for (const leak of ['me:', 'hunter2', 'token', 'abc', '/v1/x', 'frag']) expect(t).not.toContain(leak);
  });
  it('treats an address that does not parse as not this PC, and does not echo it', () => {
    const d = disclosure(ollama('not a url with secret-words'));
    expect(d.summary[1]).not.toContain('on this PC');
    expect(d.estimate.items[0]).not.toContain('on this PC');
    expect(JSON.stringify(d)).not.toContain('secret-words');
  });
  it('a model at an address that is not this PC is never described as running on this PC, in any line; a local one is', () => {
    const RUNS_HERE = /model runs on this PC|, on this PC:/;
    const remote: DisclosureInfo[] = [
      ollama('http://192.168.1.20:11434'),
      {
        ...known,
        providerId: 'openai-compatible',
        providerName: 'X',
        pricing: 'unknown',
        endpoint: 'http://192.168.1.20:8000/v1',
      },
      {
        ...known,
        providerId: 'openai-compatible',
        providerName: 'X',
        pricing: 'unknown',
        endpoint: 'http://localhost:8000/v1',
      },
    ];
    for (const info of remote) expect(all(info), `${info.providerId} ${info.endpoint}`).not.toMatch(RUNS_HERE);
    expect(all(ollama()), 'Ollama on this PC').toMatch(RUNS_HERE);
    expect(all(ollama('http://localhost:11434'))).toMatch(RUNS_HERE);
  });
  it('an OpenAI-compatible endpoint is never said to run on this PC', () => {
    const t = texts({
      ...known,
      providerId: 'openai-compatible',
      providerName: 'X',
      pricing: 'unknown',
      endpoint: 'https://api.example.com/v1',
    });
    expect(t[0]).not.toContain('on this PC');
    expect(t[2]).not.toContain('on this PC');
    expect(t[0]).toContain('X');
  });
  it('prepareDisclosure passes the typed address through', () => {
    const base = {
      projectName: 'a',
      providerId: 'ollama',
      providerName: 'Ollama',
      pricing: 'free' as const,
      fingerprint: 'abcd1234abcd1234',
      notes: { consent: null, blocked: null },
    };
    expect(prepareDisclosure({ ...base, endpoint: 'http://10.0.0.5:11434' }).estimate.items[0]).toContain(
      '10.0.0.5:11434',
    );
    expect(prepareDisclosure({ ...base, platform: 'win32' }).estimate.items[0]).toContain('on this PC');
  });
});

describe('PREPARE_FIRST does not block the sheet', () => {
  it('a project that has not been indexed yet can still open the sheet, any other block still blocks it', () => {
    const base = {
      projectName: 'a',
      providerId: 'anthropic',
      providerName: 'Anthropic',
      pricing: 'known' as const,
      fingerprint: 'abcd1234abcd1234',
    };
    expect(prepareDisclosure({ ...base, notes: { consent: null, blocked: PREPARE_FIRST } }).blocked).toBeNull();
    expect(prepareDisclosure({ ...base, notes: { consent: null, blocked: 'A meeting is running.' } }).blocked).toBe(
      'A meeting is running.',
    );
  });
});

describe('account mode: where the data goes and who is billed', () => {
  const account: DisclosureInfo = { providerId: 'howdunnit', providerName: 'Howdunnit account', pricing: 'known' };
  const others: DisclosureInfo[] = [
    known,
    { providerId: 'openai', providerName: 'OpenAI', pricing: 'known' },
    { providerId: 'openai-compatible', providerName: 'Acme Gateway', pricing: 'unknown', endpoint: 'http://x.test/v1' },
    ollama('http://box.test:11434'),
  ];
  const summaryAndLines = (i: DisclosureInfo): string => {
    const d = disclosure(i);
    return [...d.summary, ...d.lines].join('\n');
  };

  it('the cost line says the cost is included in the account, with no plan or dollar wording, whatever the provider is called', () => {
    for (const a of [account, { ...account, providerName: 'Account' }]) {
      const d = disclosure(a);
      expect(d.estimate.items[0]).toContain(ACCOUNT_BILLER);
      expect(d.estimate.items[0]).toMatch(/included/i);
      expect([d.estimate.items[0], d.estimate.note].join(' ')).not.toMatch(/plan|\$|bill/i);
    }
    for (const o of others) expect(disclosure(o).estimate.items[0]).not.toContain(ACCOUNT_BILLER);
  });
  it('the summary, the lines and the estimate say the data goes to the Howdunnit account, name no service underneath and no provider bill', () => {
    const d = disclosure(account);
    const text = [summaryAndLines(account), d.estimate.lead, ...d.estimate.items, d.estimate.note].join('\n');
    expect(text).toContain('Howdunnit account');
    expect(servicesNamedIn(text)).toEqual([]);
    expect(text).not.toMatch(/your (AI )?provider/i);
    expect(d.estimate.note).not.toMatch(/provider/i);
    for (const o of others) {
      expect(summaryAndLines(o)).not.toContain('Howdunnit account');
      expect(disclosure(o).estimate.note).toMatch(/provider/i);
    }
  });
  it('own keys still name the provider where they did', () => {
    expect(summaryAndLines(known)).toContain('Anthropic');
    expect(disclosure(ollama()).estimate.items.join(' ')).toContain('Claude');
  });
  it('the destination of the account is never this PC and never an address the user typed', () => {
    expect(remoteHost('howdunnit', '')).toBeNull();
    expect(addressIsThisPc('howdunnit', '')).toBe(false);
  });
  it('a sheet made for anthropic does not carry over to howdunnit: the sheet fingerprint differs', () => {
    const f = (providerId: string) => providerFingerprint({ providerId, model: 'claude-sonnet-5-5' });
    expect(f('howdunnit')).not.toBe(f('anthropic'));
  });
});

describe('the line about changing the provider is true in each build', () => {
  afterEach(() => {
    vi.resetModules();
    vi.doUnmock('../../../../src/shared/flavour');
  });
  async function linesIn(flavour: 'github' | 'store'): Promise<string[]> {
    vi.doMock('../../../../src/shared/flavour', () => ({
      FLAVOUR: flavour,
      accountAvailable: () => flavour === 'store',
    }));
    const m = await import('../../../../src/main/services/project/consent-text');
    return m.disclosure({ providerId: 'anthropic', providerName: 'Anthropic (Claude)', pricing: 'known' }).lines;
  }

  it('the GitHub build, which has several providers, says a change is followed without asking; the Store build, which has only the account, says nothing of a change', async () => {
    vi.resetModules();
    const github = (await linesIn('github')).filter((l) => /without asking again/.test(l));
    vi.resetModules();
    const store = (await linesIn('store')).filter((l) => /without asking again/.test(l));
    expect(github).toHaveLength(1);
    expect(github[0]).not.toMatch(/Howdunnit account/);
    expect(store).toHaveLength(0);
  });
});
