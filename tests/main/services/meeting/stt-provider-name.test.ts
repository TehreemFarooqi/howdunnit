import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import { meetingDisclosure } from '../../../../src/main/services/meeting/meeting-agreement';
import { openFailedMessage, type MeetingDeps } from '../../../../src/main/services/meeting/meeting';
import { noKeyMessage, STT_SPECS } from '../../../../src/shared/stt-providers';
import { listSttProviders } from '../../../../src/main/services/stt/registry';
import { KeyBannerView } from '../../../../src/renderer/app/settings/sections/TranscriptionSection';
import { DEEPGRAM_API, FLUX_HOST } from '../../../../src/main/services/stt/hosts';
import { deepgramProvider } from '../../../../src/main/services/stt/deepgram';
import { fakeSttProvider } from '../../../e2e/app/fake-stt';

const base = {
  projectId: 'p1',
  projectName: 'Alpha',
  microphone: true,
  autoAnswer: false,
  hideFromScreenShare: false,
  sttProviderId: 'other',
  providerName: 'A',
  answersHost: null,
  answersHere: false,
  warmsCache: false,
  destination: 'a',
  hasKey: true,
};

describe('the speech provider name in sentences', () => {
  it('the before-you-start map names the provider', () => {
    expect(meetingDisclosure({ ...base, sttName: 'Other STT' }).map[0]!.label).toContain('Other STT');
    expect(meetingDisclosure({ ...base, sttName: 'Other STT', microphone: false }).map[0]!.label).toContain(
      'Other STT',
    );
  });
  it('the unreachable sentence names the provider', () => {
    expect(openFailedMessage('Other STT')).toContain('Other STT');
  });
  it('the missing-key sentence names the provider', () => {
    expect(noKeyMessage('Other STT')).toContain('Other STT');
  });
  it('the banner names the provider', () => {
    const html = renderToStaticMarkup(
      React.createElement(KeyBannerView, {
        banner: { project: 'x', projectId: 'p', added: false },
        sttName: 'Other STT',
        onBack: () => undefined,
      }),
    );
    expect(html).toContain('Other STT');
    const added = renderToStaticMarkup(
      React.createElement(KeyBannerView, {
        banner: { project: 'x', projectId: 'p', added: true },
        sttName: 'Other STT',
        onBack: () => undefined,
      }),
    );
    expect(added).toContain('Other STT');
  });
  it('the shipped and the test providers carry a name', () => {
    expect(deepgramProvider.name).toBe('Deepgram');
    expect(fakeSttProvider.name.length).toBeGreaterThan(0);
  });
  it('every registered provider has a matching spec', () => {
    const providers = listSttProviders();
    expect(providers.length).toBeGreaterThan(0);
    for (const p of providers) {
      const spec = STT_SPECS.find((s) => s.id === p.id);
      expect(spec, `${p.id} needs an entry in STT_SPECS`).toBeDefined();
      expect({ name: p.name, displayName: p.displayName, needsApiKey: p.needsApiKey }).toEqual({
        name: spec?.name,
        displayName: spec?.displayName,
        needsApiKey: spec?.needsKey,
      });
    }
  });
  it('every spec has a registered provider, so no name or key rule in the specs belongs to a provider that is not there', () => {
    const ids = listSttProviders().map((p) => p.id);
    expect(STT_SPECS.length).toBeGreaterThan(0);
    for (const spec of STT_SPECS) expect(ids, `${spec.id} needs a provider in the registry`).toContain(spec.id);
  });
  it('the hosts are the two Deepgram addresses', () => {
    expect(DEEPGRAM_API).toBe('https://api.deepgram.com');
    expect(FLUX_HOST).toBe('api.deepgram.com');
  });
});

describe('the name is required, never defaulted', () => {
  it('a disclosure, the service deps and the banner each need the name', () => {
    // @ts-expect-error sttName is required
    const input: Parameters<typeof meetingDisclosure>[0] = base;
    // @ts-expect-error sttName is required
    const deps: Pick<MeetingDeps, 'sttName'> = {};
    // @ts-expect-error sttName is required
    const props: React.ComponentProps<typeof KeyBannerView> = {
      banner: { project: 'x', projectId: 'p', added: false },
      onBack: () => undefined,
    };
    expect([input, deps, props]).toHaveLength(3);
  });
});
