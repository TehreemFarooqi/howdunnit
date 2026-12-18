import { describe, expect, it } from 'vitest';
import { answerDestination } from '../../../../src/main/services/llm/destination';
import { servicesNamedIn } from '../../../helpers/account-wording';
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
    expect(d.map).toHaveLength(4);
    expect(d.map[0]!.label).toContain('Deepgram');
    expect(d.map[0]!.text).toMatch(/microphone/i);
    // Row 0: the audio goes to the transcription provider.
    expect(d.map[0]!.text).toMatch(/audio/i);
    expect(d.map[0]!.text).toMatch(/transcribe/i);
    // Row 1: the project notes and the recent words of the meeting go to the answers provider, with each question.
    expect(d.map[1]!.label).toContain('Anthropic (Claude)');
    expect(d.map[1]!.text).toMatch(/question/i);
    expect(d.map[1]!.text).toMatch(/project notes/i);
    expect(d.map[1]!.text).toMatch(/meeting/i);
    // Row 2: what others say goes to the same provider, as it is heard, to find questions.
    expect(d.map[2]!.label).toContain('Anthropic (Claude)');
    expect(d.map[2]!.text).toMatch(/others say|what is heard|heard/i);
    expect(d.map[2]!.text).toMatch(/questions/i);
    // Row 3: what Howdunnit keeps is said to be no transcript, never that it is sent, stored, saved or uploaded.
    expect(d.map[3]!.label).toMatch(/kept/i);
    expect(d.map[3]!.text).toMatch(/\bno\b[^.]*transcript/i);
    expect(d.map[3]!.text).not.toMatch(
      /(sent|stored|saved|uploaded)[^.]*transcript|transcript[^.]*(is|are) (sent|stored|saved|uploaded|kept)/i,
    );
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
    // Microphone off: the audio row says PC audio now, and the microphone if it is switched on.
    const micOff = rows({ microphone: false })[0]!.text;
    expect(micOff).toMatch(/PC audio/i);
    expect(micOff).toMatch(/microphone/i);
    expect(micOff).toMatch(/switch/i);
    expect(micOff).toMatch(/during the meeting/i);
    expect(rows()[0]!.text).not.toMatch(/switch/i);
    // Automatic answers off: their row says what is sent if they are switched on during the meeting; on, it is said without a condition.
    const autoOff = rows({ autoAnswer: false })[2]!.text;
    expect(autoOff).toMatch(/switch/i);
    expect(autoOff).toMatch(/during the meeting/i);
    expect(autoOff).toMatch(/others say/i);
    expect(autoOff).toMatch(/question/i);
    expect(rows({ autoAnswer: true })[2]!.text).not.toMatch(/switch/i);
  });

  it('automatic answers on change the row of what is heard, from sent if switched on later to sent from the start', () => {
    const off = rows()[2]!;
    const on = rows({ autoAnswer: true })[2]!;
    expect(on.text).not.toBe(off.text);
    expect(on.label).toContain('Anthropic (Claude)');
    // The other rows do not depend on the switch.
    expect(rows({ autoAnswer: true })[0]).toEqual(rows()[0]);
    expect(rows({ autoAnswer: true })[1]).toEqual(rows()[1]);
  });

  it('names the one answers provider for the questions and for what is heard', () => {
    const d = meetingDisclosure({
      ...base,
      autoAnswer: true,
      providerName: 'Google (Gemini)',
      destination: '["gemini","","g1"]',
    });
    expect(d.map[1]!.label).toContain('Google (Gemini)');
    expect(d.map[2]!.label).toContain('Google (Gemini)');
    expect(d.map[1]!.label).not.toContain('Anthropic');
  });

  it('names the host the answers go to when it is not this PC, in both rows that name the provider', () => {
    const remote = rows({ answersHost: 'gpu-box.example:8080' });
    expect(remote[1]!.label).toContain('gpu-box.example:8080');
    expect(remote[2]!.label).toContain('gpu-box.example:8080');
    expect(remote[0]!.label).not.toContain('gpu-box');
    for (const label of rows().map((r) => r.label)) expect(label).not.toContain(':');
  });

  it('a provider at another machine is never called local, and one on this PC says it runs here', () => {
    const ollama = { providerName: ollamaSpec.displayName };
    const remote = rows({ ...ollama, answersHost: 'gpu-box.example:8080' });
    for (const row of [remote[1]!, remote[2]!]) {
      expect(row.label).toContain('gpu-box.example:8080');
      expect(row.label).not.toMatch(/local/i);
    }
    const here = rows({ ...ollama, answersHere: true });
    const hosted = rows({ ...ollama });
    for (const i of [1, 2]) {
      expect(here[i]!.label).not.toBe(hosted[i]!.label);
      expect(here[i]!.label).toContain(ollamaSpec.displayName);
      expect(here[i]!.label).not.toContain('gpu-box');
    }
  });

  it('the row of what is heard says the turns before a question go too, with the microphone whether it starts on or off', () => {
    for (const microphone of [true, false])
      for (const autoAnswer of [true, false]) expect(rows({ microphone, autoAnswer })[2]!.text).toMatch(/microphone/i);
  });

  it('the cache request is in the answers row only when it will be made', () => {
    const on = rows({ warmsCache: true })[1]!;
    const off = rows({ warmsCache: false })[1]!;
    expect(on.text).not.toBe(off.text);
    expect(on.text.startsWith(off.text)).toBe(true);
    expect(on.label).toBe(off.label);
    expect(rows({ warmsCache: true })[2]).toEqual(rows({ warmsCache: false })[2]);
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
  const text = (rows: { label: string; text: string }[]): string => rows.map((r) => `${r.label}\n${r.text}`).join('\n');
  it('says Howdunnit account, and names no service underneath or billing, only when the account is the answers provider', () => {
    const account = meetingDisclosure({ ...base, providerName: 'Howdunnit account', billedByHowdunnit: true }).map;
    expect(text(account)).toContain('Howdunnit account');
    expect(servicesNamedIn(text(account))).toEqual([]);
    expect(text(account)).not.toMatch(/plan|billed/i);
    for (const o of [base, { ...base, providerName: 'OpenAI' }, { ...base, answersHost: 'box.test:1234' }]) {
      const t = text(meetingDisclosure(o).map);
      expect(t).not.toContain('Howdunnit account');
      expect(t).not.toMatch(/billed/i);
    }
  });
  it('an agreement made for another provider does not carry over to the account', () => {
    const llm = { provider: 'anthropic', model: 'claude-sonnet-5-5', maxTokens: 1 } as never;
    const own = meetingFingerprint({ ...base, destination: answerDestination(llm) });
    const account = meetingFingerprint({
      ...base,
      destination: answerDestination({ ...(llm as object), provider: 'howdunnit' } as never),
    });
    expect(account).not.toBe(own);
  });
});

describe('the speech row through the account', () => {
  const rows = (billedByHowdunnit: boolean) =>
    meetingDisclosure({ ...base, sttName: 'Deepgram', billedByHowdunnit }).map;
  it('is labelled with the account, names no speech service and has only the audio sentence', () => {
    const r = rows(true)[0]!;
    expect(r.label).toContain('Howdunnit account');
    expect(servicesNamedIn(`${r.label} ${r.text}`)).toEqual([]);
    expect(r.text).not.toMatch(/pass|minute/i);
  });
  it('has a label of its own, different from the questions row', () => {
    const labels = rows(true).map((r) => r.label);
    expect(new Set(labels).size).toBe(labels.length);
    expect(labels[0]).toContain('Howdunnit account');
  });
  it('with own keys the row is labelled with the speech service', () => {
    expect(rows(false)[0]!.label).toBe('To Deepgram');
  });
});
