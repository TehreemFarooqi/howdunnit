import React from 'react';
import type { SettingsProps } from '../../useSettings';
import { LlmSection } from '../../fields/LlmSection';

export function AnswersSection({ settings, update }: SettingsProps): React.JSX.Element {
  return (
    <section data-testid="settings-answers">
      <h2 className="title app-settings__heading">Answers</h2>
      <LlmSection settings={settings} update={update} grouped providerNotice />
    </section>
  );
}
