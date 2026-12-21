import React from 'react';
import { accountAvailable } from '../../../../shared/flavour';
import { isAccountProviderId } from '../../../../shared/providers';
import type { SettingsProps } from '../../useSettings';
import { LlmSection } from '../../fields/LlmSection';
import { AccountPanel } from '../AccountPanel';

/** The Store build answers through the Howdunnit account alone: its panel is the whole section. The GitHub build lists the providers. */
export function AnswersSection({ settings, update }: SettingsProps): React.JSX.Element {
  return (
    <section data-testid="settings-answers">
      <h2 className="title app-settings__heading">Answers</h2>
      {accountAvailable() ? (
        <AccountPanel listed chosen inUse={isAccountProviderId(settings.llm.provider)} />
      ) : (
        <LlmSection settings={settings} update={update} grouped providerNotice />
      )}
    </section>
  );
}
