import { z } from 'zod';
import { isStoredProjectPath } from './path-rules';
import { addressSpecs } from './provider-endpoints';
import { isAccountProviderId } from './providers';
import type { DeepPartial, ProjectEntry, Settings } from './types';

// Every settings patch from a renderer is parsed with settingsPatchSchema.
// Unknown keys are rejected at every level. Only the addresses of the providers
// called at an address the user types are user-set; keyed cloud providers
// (Anthropic, OpenAI, Gemini, Deepgram) have no host field, so a renderer cannot
// redirect a key held in main.

function isPlainHttpUrl(value: string): boolean {
  // White space inside an address: the page's URL parser and main's do not agree about it.
  if (/\s/.test(value.trim())) return false;
  try {
    const u = new URL(value);
    const http = u.protocol === 'http:' || u.protocol === 'https:';
    return http && u.username === '' && u.password === '' && u.search === '' && u.hash === '';
  } catch {
    return false;
  }
}

const id = z
  .string()
  .regex(/^[\w-]+$/)
  .max(64);
const httpUrl = z
  .string()
  .max(2048)
  .refine(isPlainHttpUrl, 'must be an http(s) URL without credentials, query or fragment');
const baseUrl = z.union([z.literal(''), httpUrl]);
const hotkey = z.string().max(64);

/** A strict object whose fields are all optional (a patch). */
function section<T extends z.ZodRawShape>(shape: T) {
  return z.strictObject(shape).partial();
}

/**
 * One section per address provider, under its settings key: the address, and the endpoint's name when the provider keeps one.
 * An empty address is accepted only for a provider with no default address, where it means no call is made.
 */
const endpointsPatch = section(
  Object.fromEntries(
    addressSpecs().map((s) => [
      s.settingsKey,
      section({
        baseURL: s.defaultAddress ? httpUrl : baseUrl,
        ...('defaultLabel' in s ? { label: z.string().max(64) } : {}),
      }),
    ]),
  ),
);

const overlayPatch = section({
  opacity: z.number().min(0.2).max(1),
  fontSize: z.number().int().min(8).max(32),
});

const llmFields = {
  provider: id,
  // Empty is allowed: a provider with no default model (Ollama, an OpenAI-compatible address) starts with none, and the screens say one is needed.
  model: z.string().max(128),
  maxTokens: z.number().int().min(1).max(200_000),
  endpoints: endpointsPatch,
};

const patchShape = {
  // A page never writes the account provider. The Store build starts on it and offers no other (its default provider); the GitHub build does not offer it.
  // Kept, not dropped: the stored shape below is the only one that may hold it, so no patch from a page can ever put it there.
  llm: section({
    ...llmFields,
    provider: id.refine((v) => !isAccountProviderId(v), { message: 'set by the build, not by a page' }),
  }),
  stt: section({
    provider: id,
  }),
  overlay: overlayPatch,
  hotkeys: section({ toggleVisibility: hotkey, askNow: hotkey }),
  transcript: section({
    windowChars: z.number().int().min(500).max(50_000),
  }),
  meeting: section({
    /** Answer a question heard in a meeting without a key press, when it is about the project. */
    autoAnswer: z.boolean(),
    /** Listen to the microphone as well as the PC audio during a meeting. Off: PC audio only. */
    microphone: z.boolean(),
    /** The microphone a meeting starts with. A device name is stored, so both strings are bounded. Not writable by the bar (barSettingsPatchSchema). */
    micDevice: z.strictObject({ id: z.string().min(1).max(256), label: z.string().max(256) }).nullable(),
    /** Leave the meeting bar out of screen capture. Main window only: not in barSettingsPatchSchema (T12). */
    hideFromScreenShare: z.boolean(),
  }),
  setupDone: z.boolean(),
  appearance: section({ theme: z.enum(['dark', 'light', 'system']) }),
};

/** What a renderer may change. It has no `projects`: a renderer can never put a folder path into settings. */
export const settingsPatchSchema = z.strictObject(patchShape).partial();

/**
 * What the meeting bar's page may change: its own opacity and text size, and whether a heard question is answered on its own. Nothing
 * else, so a bar that has been taken over cannot move a provider address, show itself in screen shares, or switch the
 * microphone. Any other key makes the whole patch refused.
 */
export const barSettingsPatchSchema = z
  .strictObject({
    overlay: overlayPatch,
    meeting: section({ autoAnswer: z.boolean() }),
  })
  .partial();

/** What the bar sends to change a setting. */
export type BarSettingsPatch = z.infer<typeof barSettingsPatchSchema>;

export const projectEntry = z.strictObject({
  id,
  name: z.string().min(1).max(200),
  // A Windows drive or UNC path, or a POSIX absolute path that does not start with "//".
  // Either shape can be stored. Main drops the shape this system cannot open when it loads the file.
  // This schema is also loaded where process.platform may not exist, so it does not choose one.
  path: z.string().max(1024).refine(isStoredProjectPath, 'must be an absolute path'),
  // A damaged one is dropped on its own: the project it stands on stays.
  accountProject: z
    .string()
    .regex(/^[0-9a-f]{32}$/)
    .optional()
    .catch(undefined),
});

/** Stored settings: what a page may patch, except that the answers provider may also be the account provider, which the Store build's own default writes. */
const storedShape = { ...patchShape, llm: section(llmFields) };

/** What settings.json may hold: everything a renderer can patch, plus the project list that only main writes. */
const storedSettingsSchema = z
  .strictObject({
    ...storedShape,
    projects: z.array(projectEntry).max(50),
    activeProjectId: id.nullable(),
  })
  .partial();

function isPlainObject(v: unknown): v is Record<string, unknown> {
  return typeof v === 'object' && v !== null && !Array.isArray(v);
}

function sanitize(schema: z.ZodType, value: unknown): unknown {
  let s = schema;
  while (s instanceof z.ZodOptional) s = s.unwrap() as z.ZodType;
  if (s instanceof z.ZodObject) {
    if (!isPlainObject(value)) return undefined;
    const out: Record<string, unknown> = {};
    for (const [key, child] of Object.entries(s.shape)) {
      if (!Object.hasOwn(value, key)) continue;
      const kept = sanitize(child as z.ZodType, value[key]);
      if (kept !== undefined) out[key] = kept;
    }
    return out;
  }
  const parsed = s.safeParse(value);
  return parsed.success ? parsed.data : undefined;
}

/**
 * Reads a settings.json that may be damaged or edited by hand: keeps every field that is
 * valid, drops unknown or invalid ones (never throws). Merging the result over the
 * defaults fills what is missing. Only keys named in the schema are copied, so a
 * stored "__proto__" is dropped here.
 */
export function sanitizeStoredSettings(raw: unknown): DeepPartial<Settings> {
  let input = raw;
  let projects: ProjectEntry[] | undefined;
  if (isPlainObject(input) && Array.isArray(input.projects)) {
    const seen = new Set<string>();
    projects = [];
    for (const item of input.projects.slice(0, 50)) {
      const p = projectEntry.safeParse(item);
      if (p.success && !seen.has(p.data.id)) {
        seen.add(p.data.id);
        projects.push(p.data);
      }
    }
    input = { ...input, projects: undefined };
  }
  const out = (sanitize(storedSettingsSchema, input) ?? {}) as Record<string, unknown>;
  if (projects && projects.length > 0) out.projects = projects;
  if (typeof out.activeProjectId === 'string' && !projects?.some((p) => p.id === out.activeProjectId)) {
    out.activeProjectId = null;
  }
  return out as DeepPartial<Settings>;
}
