import React from 'react';
import type { DeepPartial, Settings } from '../../../shared/types';
import { defaultAnswerModel } from '../../../shared/models';

/**
 * The one settings patch for choosing a provider: the provider and the model that belongs to it, saved together.
 * A provider with a default model gets it; one with none (Ollama, an OpenAI-compatible address) gets an empty model,
 * so a name is never carried from one provider to another. The address is not part of it, so the destination the
 * user agreed to is only ever changed by the address fields.
 */
export function providerChangePatch(providerId: string): DeepPartial<Settings> {
  return { llm: { provider: providerId, model: defaultAnswerModel(providerId) ?? '' } };
}

/** The provider select's change handler: saves the patch for the provider chosen. */
export function providerSelectHandler(
  save: (patch: DeepPartial<Settings>) => unknown,
): (e: { target: { value: string } }) => void {
  return (e) => {
    void save(providerChangePatch(e.target.value));
  };
}

/** The line under the Model field when no model is chosen, or null. */
export function modelHint(model: string): string | null {
  return model.trim() === '' ? 'Choose a model for this provider.' : null;
}

/**
 * The one line Settings, Answers shows when the person is about to change where prepared projects' data goes. It is true because consent
 * to send a project names no provider: builds and answers use the provider, address and key set here from then on (T9, T25).
 */
export const PROVIDER_CHANGE_NOTICE = 'Data from your prepared projects goes to this provider and account from now on.';

/**
 * Whether the notice shows: only where it is enabled (Settings, not first-run setup, where nothing is prepared yet), after the provider or
 * its address was changed on this visit, or while a stored key is being replaced (a first key is not a change of account).
 */
export function providerNoticeShown(i: {
  enabled: boolean;
  destinationChanged: boolean;
  hasKey: boolean;
  typingKey: boolean;
}): boolean {
  return i.enabled && (i.destinationChanged || (i.hasKey && i.typingKey));
}

/** The notice as a quiet line under the provider's fields, or nothing. */
export function ProviderNotice({ shown }: { shown: boolean }): React.JSX.Element | null {
  if (!shown) return null;
  return React.createElement(
    'p',
    { className: 'body-s hd-muted provider-notice', 'data-testid': 'provider-change-notice' },
    PROVIDER_CHANGE_NOTICE,
  );
}
