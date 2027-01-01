import { createHash } from 'node:crypto';
import { describe, expect, it } from 'vitest';
import { answerDestination } from '../../../../src/main/services/llm/destination';
import { ollamaSpec } from '../../../../src/shared/provider-specs/ollama';
import {
  AGREEMENT_TTL_MS,
  MEETING_NOTE,
  createAgreementStore,
  meetingDisclosure,
  meetingFingerprint,
} from '../../../../src/main/services/meeting/meeting-agreement';

const base = {
  projectId: 'p1',
  projectName: 'Alpha',
  microphone: true,
  autoAnswer: false,
  hideFromScreenShare: false,
  sttProviderId: 'deepgram',
  sttName: 'Deepgram',
  providerName: 'Anthropic (Claude)',
  answersHost: null as string | null,
  answersHere: false,
  warmsCache: false,
  destination: '["anthropic","","m1"]',
  hasKey: true,
};

describe('meetingDisclosure', () => {
  const rows = (o: Partial<typeof base> = {}) => meetingDisclosure({ ...base, ...o }).map;

  it('maps what goes where: audio to the speech provider, questions and project to the answers provider', () => {
    const d = meetingDisclosure(base);
    expect(d.map).toHaveLength(3);
    expect(d.map[0]!.label).toContain('Deepgram');
    expect(d.map[0]!.text).toMatch(/microphone/i);
    // Row 0: the audio goes to the transcription provider.
    expect(d.map[0]!.text).toMatch(/audio/i);
    expect(d.map[0]!.text).toMatch(/into text/i);
    // Row 1: each question, the conversation and the project go to the answers provider, and what is said if auto-answer is on.
    expect(d.map[1]!.label).toContain('Anthropic (Claude)');
    expect(d.map[1]!.text).toMatch(/question/i);
    expect(d.map[1]!.text).toMatch(/project/i);
    expect(d.map[1]!.text).toMatch(/conversation/i);
    expect(d.map[1]!.text).toMatch(/what is said/i);
    // Row 2: what is kept is said to be no audio and no transcript.
    expect(d.map[2]!.label).toMatch(/kept/i);
    expect(d.map[2]!.text).toMatch(/\bno audio\b.*\bno transcript\b/i);
    expect(d.note).toBe(MEETING_NOTE);
  });

  it('microphone off changes what the audio row says it sends now, and still names the speech provider', () => {
    const on = rows()[0]!;
    const off = rows({ microphone: false })[0]!;
    expect(off.label).toContain('Deepgram');
    expect(off.text).not.toBe(on.text);
    expect(off.text).toMatch(/microphone/i);
  });

  it('the live switches are disclosed: off, a row still says what switching on during the meeting would send', () => {
    const micOff = rows({ microphone: false })[0]!.text;
    expect(micOff).toMatch(/PC audio/i);
    expect(micOff).toMatch(/microphone.*if you turn it on/i);
    expect(rows()[0]!.text).not.toMatch(/turn it on/i);
    expect(rows({ autoAnswer: false })[1]!.text).toMatch(/if you turn on auto-answer.*what is said/i);
    expect(rows({ autoAnswer: true })[1]!.text).not.toMatch(/if you turn on/i);
  });

  it('automatic answers change only the answers row', () => {
    const off = rows();
    const on = rows({ autoAnswer: true });
    expect(on[1]!.text).not.toBe(off[1]!.text);
    expect(on[1]!.label).toBe(off[1]!.label);
    expect(on[0]).toEqual(off[0]);
    expect(on[2]).toEqual(off[2]);
  });

  it('names the one answers provider', () => {
    const d = meetingDisclosure({ ...base, providerName: 'Google (Gemini)', destination: '["gemini","","g1"]' });
    expect(d.map[1]!.label).toContain('Google (Gemini)');
    expect(d.map[1]!.label).not.toContain('Anthropic');
  });

  it('names the host the answers go to when it is not this PC', () => {
    const remote = rows({ answersHost: 'gpu-box.example:8080' });
    expect(remote[1]!.label).toContain('gpu-box.example:8080');
    expect(remote[0]!.label).not.toContain('gpu-box');
    for (const label of rows().map((r) => r.label)) expect(label).not.toContain(':');
  });

  it('a provider at another machine is never called local, and one on this PC says it runs here', () => {
    const ollama = { providerName: ollamaSpec.displayName };
    const remote = rows({ ...ollama, answersHost: 'gpu-box.example:8080' });
    expect(remote[1]!.label).toContain('gpu-box.example:8080');
    expect(remote[1]!.label).not.toMatch(/local/i);
    const here = rows({ ...ollama, answersHere: true });
    const hosted = rows({ ...ollama });
    expect(here[1]!.label).not.toBe(hosted[1]!.label);
    expect(here[1]!.label).toContain(ollamaSpec.displayName);
    expect(here[1]!.label).not.toContain('gpu-box');
  });

  it('the cache request is in the answers row only when it will be made', () => {
    const on = rows({ warmsCache: true });
    const off = rows({ warmsCache: false });
    expect(on[1]!.text).not.toBe(off[1]!.text);
    expect(on[1]!.text.startsWith(off[1]!.text)).toBe(true);
    expect(on[1]!.label).toBe(off[1]!.label);
    expect(on[0]).toEqual(off[0]);
    expect(on[2]).toEqual(off[2]);
  });

  it('carries the three switches and whether a key is needed', () => {
    expect(meetingDisclosure(base)).toMatchObject({
      microphone: true,
      autoAnswer: false,
      hideFromScreenShare: false,
      needsKey: false,
      projectName: 'Alpha',
    });
    expect(
      meetingDisclosure({ ...base, microphone: false, autoAnswer: true, hideFromScreenShare: true, hasKey: false }),
    ).toMatchObject({ microphone: false, autoAnswer: true, hideFromScreenShare: true, needsKey: true });
  });

  it('carries the sentence main wrote for no usable answers provider, or null', () => {
    expect(meetingDisclosure(base).blocked).toBeNull();
    expect(meetingDisclosure({ ...base, blocked: null }).blocked).toBeNull();
    expect(meetingDisclosure({ ...base, blocked: 'Add an API key for Anthropic (Claude) first.' }).blocked).toBe(
      'Add an API key for Anthropic (Claude) first.',
    );
    // what is blocked is not what the agreement covers
    expect(meetingDisclosure({ ...base, blocked: 'Choose a model for Ollama first.' }).fingerprint).toBe(
      meetingDisclosure(base).fingerprint,
    );
  });

  it('keeps the fingerprint to what it covered before, so new wording asks nobody to agree again', () => {
    const covered = ['p1', true, false, false, 'deepgram', '["anthropic","","m1"]'];
    const expected = createHash('sha256').update(JSON.stringify(covered)).digest('hex').slice(0, 16);
    for (const billedByHowdunnit of [false, true])
      expect(meetingDisclosure({ ...base, billedByHowdunnit }).fingerprint).toBe(expected);
  });

  it('the fingerprint is 16 hex characters, stable, and changes with each thing it covers', () => {
    const f = meetingDisclosure(base).fingerprint;
    expect(f).toMatch(/^[0-9a-f]{16}$/);
    expect(meetingDisclosure({ ...base }).fingerprint).toBe(f);
    // what is not covered does not move it
    expect(meetingDisclosure({ ...base, hasKey: false }).fingerprint).toBe(f);
    expect(meetingDisclosure({ ...base, providerName: 'Another name' }).fingerprint).toBe(f);
    expect(meetingDisclosure({ ...base, projectName: 'Renamed' }).fingerprint).toBe(f);
    // what is covered does
    const changed = [
      meetingDisclosure({ ...base, projectId: 'p2' }).fingerprint,
      meetingDisclosure({ ...base, microphone: false }).fingerprint,
      meetingDisclosure({ ...base, autoAnswer: true }).fingerprint,
      meetingDisclosure({ ...base, hideFromScreenShare: true }).fingerprint,
      meetingDisclosure({ ...base, sttProviderId: 'other' }).fingerprint,
      // the destination: another provider, another address, another model
      meetingDisclosure({ ...base, destination: '["gemini","","m1"]' }).fingerprint,
      meetingDisclosure({ ...base, destination: '["anthropic","http://elsewhere","m1"]' }).fingerprint,
      meetingDisclosure({ ...base, destination: '["anthropic","","m2"]' }).fingerprint,
    ];
    for (const c of changed) expect(c).not.toBe(f);
    expect(new Set(changed).size).toBe(changed.length);
  });
});

describe('the agreement note', () => {
  const note = {
    projectId: 'p1',
    microphone: true,
    autoAnswer: true,
    hideFromScreenShare: true,
    destination: 'anthropic',
  };

  it('is returned once', () => {
    const s = createAgreementStore(() => 0);
    s.grant(note);
    expect(s.take()).toEqual(note);
    expect(s.take()).toBeNull();
  });

  it('is good at exactly its lifetime and not a millisecond after', () => {
    let t = 1000;
    const s = createAgreementStore(() => t);
    s.grant(note);
    t += AGREEMENT_TTL_MS;
    expect(s.take()).toEqual(note);
    s.grant(note);
    t += AGREEMENT_TTL_MS + 1;
    expect(s.take()).toBeNull();
  });

  it('is gone after a stale take, so a late start cannot find it again', () => {
    let t = 0;
    const s = createAgreementStore(() => t);
    s.grant(note);
    t = 40_000;
    expect(s.take()).toBeNull();
    t = 41_000;
    expect(s.take()).toBeNull();
  });

  it('is gone after clear', () => {
    const s = createAgreementStore(() => 0);
    s.grant(note);
    s.clear();
    expect(s.take()).toBeNull();
  });

  it('a second grant replaces the first and restarts the clock', () => {
    let t = 0;
    const s = createAgreementStore(() => t);
    s.grant(note);
    t = 20_000;
    s.grant({
      projectId: 'p2',
      microphone: false,
      autoAnswer: false,
      hideFromScreenShare: false,
      destination: 'ollama',
    });
    t = 45_000;
    expect(s.take()).toEqual({
      projectId: 'p2',
      microphone: false,
      autoAnswer: false,
      hideFromScreenShare: false,
      destination: 'ollama',
    });
  });

  it('what is taken is a copy: changing it does not change a later note', () => {
    const s = createAgreementStore(() => 0);
    const given = { projectId: 'p1', microphone: true, autoAnswer: true, hideFromScreenShare: false, destination: 'a' };
    s.grant(given);
    given.destination = 'b';
    expect(s.take()?.destination).toBe('a');
  });
});

describe('account mode on the meeting sheet', () => {
  const account = (o: Partial<typeof base> = {}) =>
    meetingDisclosure({ ...base, providerName: 'Howdunnit account', billedByHowdunnit: true, ...o }).map;
  const text = (rows: { label: string; text: string }[]): string => rows.map((r) => `${r.label}\n${r.text}`).join('\n');

  it('the audio row names Deepgram and the answers row names Anthropic, through Howdunnit', () => {
    // The speech service of the account is named whatever the settings hold.
    const r = account({ sttName: 'Another speech service' });
    expect(r[0]!.label).toContain('Deepgram');
    expect(r[0]!.label).not.toContain('Another');
    expect(r[1]!.label).toContain('Anthropic (Claude), through Howdunnit');
    expect(text(r)).not.toMatch(/plan|billed/i);
  });
  it('says "through Howdunnit" only when the account is the answers provider', () => {
    for (const o of [base, { ...base, providerName: 'OpenAI' }, { ...base, answersHost: 'box.test:1234' }])
      expect(text(meetingDisclosure(o).map)).not.toContain('through Howdunnit');
  });
  it('an agreement made for another provider does not carry over to the account', () => {
    const llm = { provider: 'anthropic', model: 'claude-sonnet-5-5', maxTokens: 1 } as never;
    const own = meetingFingerprint({ ...base, destination: answerDestination(llm) });
    const through = meetingFingerprint({
      ...base,
      destination: answerDestination({ ...(llm as object), provider: 'howdunnit' } as never),
    });
    expect(through).not.toBe(own);
  });
  it('with own keys the audio row is labelled with the speech service', () => {
    expect(meetingDisclosure(base).map[0]!.label).toBe('To Deepgram');
  });
});
