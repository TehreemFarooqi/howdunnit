# Providers

Choose an answer provider in **Settings → Answers**. For typed questions, that is the only service you need. Anthropic is the default, and the provider Howdunnit is developed and measured on.

| Provider | Setup |
|---|---|
| Anthropic (default) | Enter an Anthropic API key. |
| OpenAI | Enter an OpenAI API key. |
| Google Gemini | Enter a Gemini API key. |
| Ollama | Set the address and choose a model you have pulled. The default address is `http://localhost:11434`. Howdunnit asks Ollama for a context large enough for each request, both for questions and for preparing a project, so a long one is not cut off; a large one needs more memory, and Howdunnit says so when the computer has not enough for the model. |
| OpenAI-compatible endpoint | Enter the base URL, the model ID, and a key if the endpoint needs one. Changing the URL removes the stored key. |
| Howdunnit account (Store builds only) | Sign in. No key of your own is needed. |

Each answer goes to the one provider chosen in Settings. If it fails, the answer shows the error and no other provider is tried. Changing the provider changes where your prepared projects' data goes, under the agreement you already gave. [Preparing a project](privacy-and-consent.md#preparing-a-project)

An answer cut short by the model's output limit keeps its text, with a notice under it. When the provider declines or filters an answer, Howdunnit says so and keeps none of its text. A connection that drops before the provider finishes is a network error, and the partial text is not kept.

## While a project is prepared

A reply is used as whole only when the provider says it ended normally, and the text of a declined reply is thrown away. A key the provider refuses, no credit or quota, a reached spending limit and a model the key may not use end the preparation at once, and the card says which. Once the project is ready, they end only the reading of the history, and the project can still be used. A rate limit, an overloaded provider and a dropped connection are waited for, for up to ten minutes without an answer. A request the provider finds too large, or refuses without a reason, is asked again in smaller pieces, where smaller pieces would send less. When no reply of a model can be used, the preparation stops and says so. The card counts the files left out and the parts or pages the provider declined to write. [How a preparation goes on](architecture.md#how-an-answer-is-made)

## Default models

| Role | Anthropic | OpenAI | Gemini |
|---|---|---|---|
| Write the project notes | `claude-sonnet-5-5` | `gpt-6.2-sol` | `gemini-4-hydrogen` |
| Answer questions | `claude-sonnet-5-5` | `gpt-6.1-terra` | `gemini-4-hydrogen` |
| Describe the files, rewrite heard questions and extract decisions | `claude-haiku-5-5` | `gpt-6-luna` | `gemini-3.5-flash-lite` |

You can change the answer model in Settings; the other roles are fixed per provider. Ollama and an OpenAI-compatible endpoint use the model you choose for every role. An answer from either may take up to two minutes to start, as a model loading on your own machine can.

Answers and the question rewrite ask each model for as little reasoning as it allows, so live answers come quickly. Writing project notes uses each model's default.

## Howdunnit account

The account provider exists only in Store builds, which offer no other provider and no key fields. The GitHub build does not have it and never contacts Howdunnit's server.

Signed in, Howdunnit sends the same requests an Anthropic key would send, to `https://api.howdunnit.com`, with your session token instead of a key. The server forwards them to Anthropic with Howdunnit's own key and does not keep what they contain. It uses Claude models only: `claude-sonnet-5-5` for notes and answers, and `claude-haiku-5-5` for describing the files, the heard-question rewrite and extracting decisions. You cannot change the models. The server refuses any other model or request shape, and refuses requests once your account's allowance is used. Howdunnit pays Anthropic for these Claude calls, and the app shows no cost for them. Meetings are part of the account too: transcription uses Deepgram through the account, with no key of your own, and **Settings → Transcription** shows no provider list, key field or test. When the server refuses a request, the answer or the build shows a sentence for the reason (signed out, account stopped, paused, hours used up, answers used up, typed questions used up, no project preparation or history left for now, no project place for the project, too many requests, model not allowed, request not allowed), chosen by a code from the server and never by its text. A meeting that the server refuses to listen for ends with a sentence for the reason (signed out, account stopped or paused, listening paused, hours used up, answers used up, another meeting started with the account, too many starts), chosen the same way. A request refused as signed out (HTTP 401, or the code `not_signed_in`), or as a stopped or paused account, makes the app read the account state once: a session the server no longer knows is cleared, and every screen shows the new state. A request that cannot reach the server says Howdunnit cannot be reached, and a pending account is told to try again in a moment. [Howdunnit account](privacy-and-consent.md#howdunnit-account)

A build offers only the providers of its own kind. If settings saved by a Store build name the account and the app is then run as the GitHub build on the same PC, it starts on the default provider (Anthropic) and its default model instead; keys and projects are kept, and you choose a provider again in **Settings → Answers**. A Store build that opens settings naming any other provider starts on the account. It also refuses every key and provider test: it has no key slot to write and no own-key provider to test or list models for, whatever the window asks.

## Costs

The prepare sheet names who bills you (or says the cost is included, for the account) and gives a typical time. It gives no dollar total in advance, because the cost grows with the amount of code and settings in the project. The app shows no dollar figure: not before a build, not on the card while it runs, and not under an answer. The card shows the time left. Preparing has no spending cap, and your provider's bill is the real figure. With the Howdunnit account the sheet says the cost is included in your account. Ollama on your PC has no model charge.

## Transcription

Live meetings use **Deepgram Flux**, English only. With your own keys, add a Deepgram key in **Settings → Transcription**. Deepgram bills for audio separately from your answer provider. With the microphone on, there are two audio streams. With the Howdunnit account, no Deepgram key is needed: Howdunnit pays Deepgram for meetings.

## Keys

Enter keys in Settings. The operating system's key store encrypts them (Windows DPAPI, the login Keychain on macOS, a desktop keyring such as GNOME Keyring or KWallet on Linux), and the app's pages never receive them. On Linux without a keyring, a key is not saved and the app says so. For running from source, see [Contributing](../CONTRIBUTING.md#set-up).
