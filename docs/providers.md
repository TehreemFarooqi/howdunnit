# Providers

Choose an answer provider in **Settings → Answers**. For typed questions, that is the only service you need. Anthropic is the default, and the provider Howdunnit is developed and measured on.

| Provider | Setup |
|---|---|
| Anthropic (default) | Enter an Anthropic API key. |
| OpenAI | Enter an OpenAI API key. |
| Google Gemini | Enter a Gemini API key. |
| Ollama | Set the address and choose a model you have pulled. The default address is `http://localhost:11434`. |
| OpenAI-compatible endpoint | Enter the base URL, the model ID, and a key if the endpoint needs one. Changing the URL removes the stored key. |
| Howdunnit account (Store builds only) | Sign in. No key of your own is needed. |

Each answer goes to the one provider chosen in Settings. If it fails, the answer shows the error and no other provider is tried. Changing the provider changes where your prepared projects' data goes, under the agreement you already gave. In a Store build, choosing the Howdunnit account asks you to confirm first. [Preparing a project](privacy-and-consent.md#preparing-a-project)

An answer cut short by the model's output limit keeps its text, with a notice under it. When the provider declines or filters an answer, Howdunnit says so and keeps none of its text. A connection that drops before the provider finishes is a network error, and the partial text is not kept.

## Default models

| Role | Anthropic | OpenAI | Gemini |
|---|---|---|---|
| Write the project notes | `claude-sonnet-5-5` | `gpt-6.2-sol` | `gemini-4-hydrogen` |
| Answer questions | `claude-sonnet-5-5` | `gpt-6.1-terra` | `gemini-4-hydrogen` |
| Rewrite heard questions and extract decisions | `claude-haiku-5-5` | `gpt-6-luna` | `gemini-3.5-flash-lite` |

You can change the answer model in Settings; the other roles are fixed per provider. Ollama and an OpenAI-compatible endpoint use the model you choose for every role. Preparing a project needs a model that can call tools.

Answers and the question rewrite ask each model for as little reasoning as it allows, so live answers come quickly. Writing project notes uses each model's default.

## Howdunnit account

The account provider exists only in Store builds. The GitHub build does not have it and never contacts Howdunnit's server.

Signed in, Howdunnit sends the same requests an Anthropic key would send, to `https://api.howdunnit.com`, with your session token instead of a key. The server forwards them to Anthropic with Howdunnit's own key and keeps counts only. It uses Claude models only: `claude-sonnet-5-5` for notes and answers, and `claude-haiku-5-5` for the heard-question rewrite and for extracting decisions. You cannot change the models. The server refuses any other model or request shape, and refuses requests once your account's allowance is used. Howdunnit pays Anthropic for these Claude calls, and the app shows no cost for them. Meetings are part of the account too: transcription uses Deepgram through the account, with no key of your own, and **Settings → Transcription** shows no provider list, key field or test while answers use the account. A new account can be chosen as the answers provider like any other signed-in account. Choosing the provider asks you to confirm, naming each prepared project (the first page with no prepared project uses the account right after sign-in); a project you prepare afterwards goes to the account under its own prepare sheet. When the server refuses a request, the answer or the build shows a sentence for the reason (signed out, account stopped, paused, allowance used, too many requests, model not allowed, request not allowed), chosen by a code from the server and never by its text. A meeting that the server refuses to listen for ends with a sentence for the reason (signed out, account stopped or paused, listening paused, meeting minutes used up, too many starts), chosen the same way. A request refused as signed out (HTTP 401, or the code `not_signed_in`), or as a stopped or paused account, makes the app read the account state once: a session the server no longer knows is cleared, and every screen shows the new state. A request that cannot reach the server says Howdunnit cannot be reached, and a pending account is told to try again in a moment. [Howdunnit account](privacy-and-consent.md#howdunnit-account)

A build without the account does not use it. If settings saved by a Store build name the account and the app is then run as the GitHub build on the same PC, it starts on the default provider (Anthropic) and its default model instead; keys and projects are kept, and you choose a provider again in **Settings → Answers**. Opening a Store build on settings saved by the GitHub build keeps the provider chosen there until you choose the account.

## Costs

The prepare sheet names who bills you (or says the cost is included, for the account) and gives a typical time. It gives no dollar total in advance, because the cost grows with the number of features, which is known only once the project is mapped. For priced models, the card shows the spend as the build runs. Preparing has no spending cap, and your provider's bill is the final figure. With the Howdunnit account the sheet says the cost is included in your account, and the card and the answers show no spend.

Spend for Anthropic, OpenAI and Gemini is estimated from the [price table](../src/main/services/llm/prices.ts). Gemini's thinking tokens count at the output rate. An OpenAI-compatible endpoint's prices are unknown to Howdunnit, so no spend is shown; ask its operator. Ollama on your PC has no model charge.

## Transcription

Live meetings use **Deepgram Flux**, English only. With your own keys, add a Deepgram key in **Settings → Transcription**. Deepgram bills for audio separately from your answer provider. With the microphone on, there are two audio streams. With the Howdunnit account, no Deepgram key is needed: Howdunnit pays Deepgram for meetings.

## Keys

Enter keys in Settings. Windows encrypts them, and the app's pages never receive them. For running from source, see [Contributing](../CONTRIBUTING.md#set-up).
