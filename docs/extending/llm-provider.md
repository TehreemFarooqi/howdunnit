# Adding an LLM provider

If the vendor's API is OpenAI-compatible, you don't need a new provider. Point the built-in **OpenAI-compatible endpoint** at its address in Settings. Write a provider only for an API that is really different.

## Ask first

A new hosted provider is a new network destination: project text and a key go to it. Open an issue and ask the maintainers before you write code (see `AGENTS.md`). Then add or extend its row in [the threat model](../threat-model.md) before the code. T3 covers the fixed hosts of keyed providers; T9, T25 and T26 cover what is sent to a provider and the agreements to send it.

A vendor that needs its own SDK or AI SDK package adds a dependency, which is also ask-first. Its licence must be MIT, Apache-2.0, BSD, ISC, 0BSD, CC0 or BlueOak, and `npm run check:licenses` must pass.

## Hosted provider: the files, in order

A hosted provider has a fixed host and an API key, and no address setting, so no setting can send its key anywhere else.

1. **Spec.** Add `src/shared/provider-specs/<vendor>.ts`, shaped like `anthropic.ts` beside it, and add it to `PROVIDER_SPECS` in `src/shared/providers.ts`. The spec is a `HostedSpec` (`src/shared/provider-specs/types.ts`): `kind: 'hosted'`, `id`, `displayName`, `host`, `apiPath`, `envKey`, and `models` for the four roles `answer`, `question`, `notes` and `extract`. Every provider id, the host table, the key ids, the default models and the order of the Settings list come from this array.
2. **Vendor file.** Add `src/main/services/llm/<vendor>.ts` exporting an `LlmProvider<typeof spec.id>` (interface in `src/main/services/llm/provider.ts`). Take `id` and `displayName` from the spec, set `needsApiKey`, and set every capability flag. If the API speaks the OpenAI chat format, build it with `makeOpenAiLike` from `openai-like.ts`, with a style whose `hosted` is your provider's id.
3. **Registry.** Add the vendor under its id in `BUILT_IN` in `src/main/services/llm/registry.ts`.
4. **Model factory.** Add an entry to `MODEL_FACTORIES` in `src/main/services/llm/ai-sdk.ts`. It builds the AI SDK model that writes project notes and extracts decisions. No call the build makes sends a tool. Pass the key explicitly and the base URL from `PROVIDER_HOSTS`, with no environment fallback. An OpenAI-compatible API can use `createOpenAICompatible`, which is already installed; a vendor with its own AI SDK package also gets an `import('<package>')` line in `preloadAgentLibraries()` in the same file.
5. **Prices.** Add every model the spec names to `src/main/services/llm/prices.ts`. Without one for the `notes` model, the prepare sheet says that the prices are unknown.
6. **Key variable.** Add the spec's `envKey` as an empty `NAME=` line to `.env.example`. An unpackaged run reads the key from that variable when none is stored.
7. **Docs.** Add the provider's setup line and its column of default models to `docs/providers.md`, and add its row to the Provider capabilities table in [the architecture document](../architecture.md).

The compiler catches a missing step 1 to 4: a spec without a field or a role model, an id with no vendor in `BUILT_IN` or no entry in `MODEL_FACTORIES`, a vendor filed under another id, and a vendor without a capability flag all fail `npm run typecheck`. Nothing checks steps 6 and 7.

## What the vendor file must do

Copy the closest existing vendor: `ollama.ts` for a plain `fetch` stream, `gemini.ts` or `anthropic.ts` for an SDK. The contract:

- `listModels(ctx)` returns the models for the Settings list, and a fixed list when there is no key or the call fails. Log failures with `logListStatus` and `logListFailure` from `verify-http.ts`, which record the status or the error's kind and never a body or message.
- `verify(ctx)` backs the **Test connection** button. Use `verifyByGet` from `verify-http.ts` with a cheap authenticated GET built by `apiUrl(id, path)` from `hosts.ts`. Its messages are fixed sentences, because upstream error text can echo the key.
- `stream(req, ctx)` yields `{ type: 'delta', text }` for text, `{ type: 'usage', inputTokens, outputTokens }` once, and last `{ type: 'done', end }`, where `end` is `'complete'`, `'length'` (token limit, or any end that is not clearly normal) or `'refused'` (declined or filtered). Pass `ctx.signal` to the request.
- If the stream ends before the vendor's own end event, or a read fails, and the caller did not abort, throw `ConnectionClosedError(STREAM_ENDED_EARLY)` from `provider.ts`. Without this, half an answer passes as a whole one. Rethrow the caller's own abort unchanged.
- Throw on any other failure. `src/main/services/ask/answer-runner.ts` owns the stall watchdog, error messages and cost, so don't add retries, watchdogs or cost accounting. An answer goes to one provider; no other is tried.
- Build every client with the host from the spec (through `hosts.ts`) and the key from `ctx.apiKey`. An environment base URL must never redirect a key.
- Join `req.system` with `joinSystem(req)` unless the vendor supports prompt caching for blocks marked `cacheable`.
- Build messages with `messagesWithEvidence(req)` unless the vendor has native citations. It puts the source documents into the last user message as fenced text labelled `[S1]`, `[S2]` and so on, and the app keeps only labels it supplied. Never turn model text into a reference yourself.
- Never send `temperature` to a Claude model.

## Capability flags

| Flag | What it turns on |
|---|---|
| `nativeCitations` | Source documents are sent as documents and the vendor yields `{ type: 'citation', blockIds }`. False: `messagesWithEvidence` and labels. |
| `promptCaching` | `cacheable` system blocks are cached, and a meeting sends the overview of the project notes once at the start to warm the cache. The meeting screen says so. |
| `cachedAgentSteps` | The notes build marks its requests for caching. Only the Anthropic SDK reads the marks. |
| `promptChars` | How many characters of project text one preparation request may carry. Unstated counts as 200,000. |
| `storeOptOut` | Notes builds send OpenAI's `store: false`. No effect elsewhere. |
| `streaming`, `toolUse`, `strictTools` | Change nothing: no call the app makes sends a tool. |

Set a flag true only when the vendor really does it. The pipeline adapts to the flags; no provider fakes a feature.

## Test with a stubbed fetch

Tests live in `tests/main/services/llm/`, mirroring the source. Stub `fetch` with `vi.stubGlobal('fetch', ...)` returning a `Response` around a `ReadableStream` of the vendor's chunks, run `stream()`, and assert the events. `tests/main/services/llm/ollama-stream.test.ts` is the pattern. Call `vi.unstubAllGlobals()` in `afterEach`. Cover at least a normal end, a token-limit end, a refusal, a stream cut before its end event (expect `ConnectionClosedError`), and an abort. For `verify`, `verifyByGet` takes a `fetch` option.

Some tests list the providers on purpose. `tests/shared/provider-specs.test.ts`, `tests/shared/provider-ids.test.ts` (ids, key ids, environment names) and `tests/main/services/llm/provider-host-table.test.ts` (hosts and base URLs) fail until you add the new provider. `tests/main/services/llm/providers.test.ts` fails when a default model has no price, and checks capability flags only for the providers it names, so add yours there too. Never call the real API from a test.

## Provider at an address the user types

Ollama and the OpenAI-compatible endpoint call an address set in Settings, not a fixed host. Such a provider needs steps 2 to 4 and 7 above, and a spec of kind `address` (`AddressSpec`) with no `envKey`, role models or price entry:

- `settingsKey`: the address lives at `settings.llm.endpoints.<settingsKey>.baseURL`. The settings type, defaults and schema are built from it.
- `defaultAddress`: the address used while the setting is empty. With `''` the provider makes no call until one is set.
- `defaultLabel` (optional): the endpoint keeps a name beside its address.
- `keyed`: whether a key is kept. The key belongs to the address it was saved for; changing the address deletes it. No environment variable is read for it.
- `pricing`: `free` for a model on this PC, `unknown` for someone else's server.
- `field`: the label, placeholder and hint of the address field in Settings.

The vendor file reads the address from `ctx.baseURL`, filled by `src/main/services/config/provider-context.ts`, and its `MODEL_FACTORIES` entry reads `o.baseURL`. Ask first and update those threat-model rows before the code, as for a hosted provider; `tests/renderer/app/fields/settings-endpoints.test.ts` also pins the stored shape of the default addresses.

A spec of kind `account` (`AccountSpec`) exists only for the Howdunnit account: a fixed host, a session token kept by main, and no key. It is registered only when `accountAvailable()` is true. Do not add another kind; a new destination of any kind needs its threat-model row first.

## Speech providers

A speech provider is separate. Add its spec to `STT_SPECS` in `src/shared/stt-providers.ts` (`id`, the `name` sentences use, `displayName`, `needsKey`, and `envKey` if an unpackaged run reads a key). Add its addresses to `src/main/services/stt/hosts.ts`, implement `SttProvider` (`src/main/services/stt/provider.ts`) in `src/main/services/stt/`, and register it in `src/main/services/stt/registry.ts`. The key store, the key channel and the Settings key field follow from the spec.
