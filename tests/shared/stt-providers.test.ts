import { describe, expect, it } from 'vitest';
import { STT_SPECS, KEYED_STT_IDS, keyedSttIdsOf, sttEnvKeysOf, type SttSpec } from '../../src/shared/stt-providers';
import { SECRET_IDS } from '../../src/shared/secret-ids';
import { CLOUD_PROVIDER_IDS } from '../../src/shared/providers';
import { KEYED_CUSTOM_ADDRESS_IDS } from '../../src/shared/provider-endpoints';

describe('speech provider specs', () => {
  it('every keyed speech provider can store a key', () => {
    for (const id of KEYED_STT_IDS) expect(SECRET_IDS).toContain(id);
    expect(KEYED_STT_IDS.length).toBeGreaterThan(0);
  });
  it('a keyless speech provider gets no key slot', () => {
    for (const s of STT_SPECS.filter((x) => !x.needsKey)) expect(SECRET_IDS).not.toContain(s.id);
  });
  it('the key ids are the cloud answer providers, the keyed speech providers and the keyed custom addresses, as before', () => {
    expect([...SECRET_IDS]).toEqual([...CLOUD_PROVIDER_IDS, 'deepgram', ...KEYED_CUSTOM_ADDRESS_IDS]);
    expect([...SECRET_IDS].sort()).toEqual(['anthropic', 'deepgram', 'gemini', 'openai', 'openai-compatible']);
  });
  it('a keyless speech spec contributes no key id and no environment fallback', () => {
    const keyless: SttSpec = { id: 'local-model', name: 'Local', displayName: 'Local model', needsKey: false };
    const keyed: SttSpec = {
      id: 'other',
      name: 'Other',
      displayName: 'Other',
      needsKey: true,
      envKey: 'OTHER_ENV_NAME',
    };
    expect(keyedSttIdsOf([keyless, keyed])).toEqual(['other']);
    expect(sttEnvKeysOf([keyless, keyed])).toEqual([['other', 'OTHER_ENV_NAME']]);
    expect(keyedSttIdsOf([keyless])).toEqual([]);
    expect(sttEnvKeysOf([keyless])).toEqual([]);
  });
  it('the shipped specs give the shipped key id and variable name', () => {
    expect(keyedSttIdsOf(STT_SPECS)).toEqual([...KEYED_STT_IDS]);
    expect(sttEnvKeysOf(STT_SPECS)).toEqual([['deepgram', 'DEEPGRAM_API_KEY']]);
  });
  it('speech provider ids are unique', () => {
    expect(new Set(STT_SPECS.map((s) => s.id)).size).toBe(STT_SPECS.length);
  });
});
