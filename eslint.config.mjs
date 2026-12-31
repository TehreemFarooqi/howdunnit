import js from '@eslint/js';
import regexp from 'eslint-plugin-regexp';
import tseslint from 'typescript-eslint';

// ---- Bans. A flat-config block replaces the same rule of every earlier block, so a block cannot add one ban to those before it:
// it lists them all. The helpers below compose the lists, so a block names what it adds and what it is excused from, and cannot leave one out.

const noElectron = { name: 'electron', message: 'This layer must not import Electron.' };
// The brain's reasoning layers (understand, retrieve, answer, model) work from the index; reading a file is the index layer's job.
const noFs = ['fs', 'node:fs', 'fs/promises', 'node:fs/promises'].map((name) => ({
  name,
  message: "The brain's reasoning layers read the index, never the file system.",
}));
const noElectronSubpaths = { regex: '^electron/', message: 'This layer must not import Electron.' };

const TEMP_MESSAGE = 'Make a temp folder with tempDir() from tests/helpers/temp.ts, which removes it.';

// Bans that apply to every file of the repository unless a block lists the name in `allow`.
const EVERYWHERE = {
  // The AI SDK is used in one file only.
  aiSdk: { regex: '^(ai|@ai-sdk)(/|$)', message: 'Import the AI SDK only in src/main/services/llm/ai-sdk.ts.' },
  // Outside src/shared, the shared types are imported through shared/types (types.ts); the files under shared/types/ are for each other.
  deepTypes: {
    regex: '(^|/)shared/types/',
    message: 'Import shared types from shared/types, not from a file under it.',
  },
};
// Bans for the app's own code (src/) only. Each protects a place where one thing happens; the file that owns it is excused by name.
const IN_SRC = {
  // The consent record is written by notes.ts alone; notes-usable.ts owns the key and the reader.
  consentKey: {
    regex: '(^|/)notes-usable$',
    importNames: ['CONSENT_KEY'],
    message: 'Only notes.ts uses the consent key. Consent is turned on in NotesService.grantConsent and nowhere else.',
  },
  // Electron's updater downloads and installs a new app (T40): one module sets its address and drives it.
  autoUpdater: {
    regex: '^electron(/main)?$',
    // `default` too: `import electron from 'electron'` reaches the updater as `electron.autoUpdater`.
    importNames: ['autoUpdater', 'default'],
    message: "Only src/main/services/updates/mac-updates.ts uses Electron's autoUpdater.",
  },
  // The account session token is read and written by the account service; provider-context.ts reads it for a call.
  accountToken: {
    regex: '(^|/)account-token$',
    message: 'Only src/main/services/account/ and config/provider-context.ts use the account token.',
  },
  // The agreement to listen is recorded in one place: meeting:agree. Its real dependencies are built in meeting-wiring.ts and used by ipc/meeting.ts.
  agreeDeps: {
    regex: '(^|/)meeting-wiring$',
    importNames: ['realAgreeDeps'],
    message: 'Only src/main/ipc/meeting.ts uses the real agreement wiring. The agreement is recorded in one place.',
  },
  // The app imports nothing from tests/. The end-to-end test doubles (tests/e2e/app) are built apart and never packaged; only
  // src/main/test-loader.ts reaches them, by path at run time, in an unpackaged run with HOWDUNNIT_E2E=1.
  tests: {
    regex: '(^|/)tests(/|$)',
    message:
      'The app imports nothing from tests/. Only src/main/test-loader.ts reaches the test build, by path at run time.',
  },
};
// ipcMain is imported only in src/main/ipc/handle.ts, the one place that checks the sender and the arguments.
const NO_IPC_MAIN = {
  name: 'electron',
  importNames: ['ipcMain'],
  message: 'Register IPC handlers with handle() in src/main/ipc/handle.ts only.',
};

/**
 * The `no-restricted-imports` option of a block: the bans that apply everywhere and in src, plus the block's own `paths` and `patterns`.
 * `allow` names the bans (keys of EVERYWHERE and IN_SRC, or 'ipcMain') the block is excused from. `src: false` leaves out the src-only bans.
 */
function importBans({ paths = [], patterns = [], allow = [], src = true } = {}) {
  const keep = (table) =>
    Object.entries(table)
      .filter(([k]) => !allow.includes(k))
      .map(([, v]) => v);
  return [
    'error',
    {
      paths: [...(src && !allow.includes('ipcMain') ? [NO_IPC_MAIN] : []), ...paths],
      patterns: [...keep(EVERYWHERE), ...(src ? keep(IN_SRC) : []), ...patterns],
    },
  ];
}

// Ways to reach the raw IPC registry or the capture calls through a member name. `no-restricted-properties` is one rule, so a block that adds
// media calls lists the IPC names again through this helper.
const IPC_PROPERTIES = [
  {
    property: 'ipc',
    message: 'webContents.ipc registers a handler that skips handle(). Use handle() in src/main/ipc/handle.ts.',
  },
  { property: 'ipcMain', message: 'Register IPC handlers with handle() in src/main/ipc/handle.ts only.' },
];
const MEDIA_CALLS = ['getUserMedia', 'getDisplayMedia', 'createMediaStreamSource', 'enumerateDevices'];
/** `no-restricted-properties` for a renderer block: the IPC names and every capture call except the `allowed` ones. */
function propertyBans(allowed = []) {
  const media = MEDIA_CALLS.filter((n) => !allowed.includes(n)).map((property) => ({
    property,
    message: `${property} is called in the file that owns it, not here.`,
  }));
  return ['error', ...IPC_PROPERTIES, ...media];
}

// `no-restricted-syntax` is one rule too. Selectors are named here; a block lists the names it adds to the base.
const SYNTAX = {
  consentLiteral: {
    selector: 'Literal[value=/notes-consent/], TemplateElement[value.raw=/notes-consent/]',
    message: 'The consent key is named in notes-usable.ts only.',
  },
  // The account's secret id is named in account-token.ts alone, so no other file reads or writes the token around its origin check.
  // This guards against accidental direct access (the string literal or ACCOUNT_SECRET_ID as an argument); it does not see template literals or variables.
  accountSecret: {
    selector:
      "CallExpression:matches([callee.name=/^(getSecret|setSecret|clearSecret)$/], [callee.property.name=/^(getSecret|setSecret|clearSecret)$/]) > :matches(Literal[value='howdunnit'], Identifier[name='ACCOUNT_SECRET_ID']).arguments",
    message: 'The account token is read and written through src/main/services/account/account-token.ts only.',
  },
  ipcMessage: {
    selector: 'Literal[value=/^ipc-message/], TemplateElement[value.raw=/^ipc-message/]',
    message: "Listening for 'ipc-message' skips handle(). Use handle() in src/main/ipc/handle.ts.",
  },
  // An inline style may take a colour only from a design token: var(--...), inherit, transparent or currentColor. A literal breaks one of the two themes.
  colourStyle: {
    selector:
      "JSXAttribute[name.name='style'] :matches(Property[key.name=/^(color|background|backgroundColor|borderColor|fill|stroke|outlineColor)$/], Property[key.value=/^(color|background|backgroundColor|borderColor|fill|stroke|outlineColor)$/]) > Literal[value=/^(?!var\\(|inherit$|transparent$|currentColor$)/]",
    message: 'Take a colour from a design token: var(--ink), not a literal.',
  },
  // A string inside a style attribute that holds a colour (a hex value or rgb/hsl) is refused whatever its property: `border: '1px solid #fff'`.
  colourInStyleString: {
    selector: "JSXAttribute[name.name='style'] Literal[value=/#[0-9a-fA-F]{3,8}\\b|\\b(rgb|rgba|hsl|hsla)\\(/]",
    message: 'Take a colour from a design token: var(--ink), not a literal.',
  },
  // A meeting file handles speech and keys: it holds no file system module.
  fsModule: {
    selector:
      ':matches(ImportDeclaration, ExportAllDeclaration, ExportNamedDeclaration)[source.value=/^((node:)?fs(\\/promises)?|original-fs)$/]',
    message: 'A meeting file writes no file and reads none.',
  },
  // The one exemption: the topic search checks that the index file exists. That exact import and nothing else from fs.
  fsModuleBesidesExists: {
    selector:
      ":matches(ImportDeclaration, ExportAllDeclaration, ExportNamedDeclaration)[source.value=/^((node:)?fs\\/promises|original-fs)$/], ImportDeclaration[source.value=/^(node:)?fs$/] > :matches(ImportDefaultSpecifier, ImportNamespaceSpecifier, ImportSpecifier[imported.name!='existsSync']), ExportAllDeclaration[source.value=/^(node:)?fs$/], ExportNamedDeclaration[source.value=/^(node:)?fs$/]",
    message: 'This file may import existsSync from fs and nothing else.',
  },
};
const BASE_SYNTAX = ['consentLiteral', 'accountSecret', 'ipcMessage'];
function syntaxBans(...extra) {
  return ['error', ...[...BASE_SYNTAX, ...extra].map((k) => SYNTAX[k])];
}

// Every file that handles speech, a key or the meeting socket (T1, T10).
const MEETING_FILES = [
  'src/main/services/meeting/meeting*.ts',
  'src/main/services/stt/**/*.ts',
  'src/main/services/meeting/question-call.ts',
  'src/main/services/meeting/early-answer.ts',
  'src/main/services/meeting/open-piece.ts',
  'src/main/services/meeting/conversation-search.ts',
  'src/main/brain/meeting/**/*.ts',
  'src/main/windows/display-media.ts',
  'src/main/ipc/meeting.ts',
  'tests/e2e/app/install.ts',
  'tests/e2e/app/fake-stt.ts',
];

// A cross-folder pattern for ipc/ files and the layers below it, repeated in several blocks.
const ipcSiblings = {
  regex: '^\\./(?!(handle|user-facing-error)$)',
  message:
    'An ipc file imports no other ipc file but handle and user-facing-error; take shared instances from services/registry.',
};
const noServices = { regex: '(^|/)services(/|$)', message: 'brain/ must not import from services/.' };

export default tseslint.config(
  {
    ignores: [
      'out/',
      // Build output: out/ is the packaged build; HOWDUNNIT_OUT_DIR builds go to out-<name>/.
      'out-*/',
      'dist/',
      'node_modules/',
      'release/',
      'scripts/sample/',
      'eval/**',
      '.claude/',
      '.superpowers/',
    ],
  },
  js.configs.recommended,
  ...tseslint.configs.recommended,
  {
    rules: {
      '@typescript-eslint/no-unused-vars': ['error', { argsIgnorePattern: '^_' }],
      '@typescript-eslint/consistent-type-imports': 'error',
    },
  },
  // A pattern that can take far longer than its text is long holds the process that runs it. This covers the code that
  // reads facts out of a project, looks places up and writes the notes: it runs patterns over whole files.
  {
    files: [
      'src/main/brain/{lookup,understand/facts,understand/guide,understand/sentences}/**/*.ts',
      'src/main/brain/index/{pieces,store}/**/*.ts',
      'src/main/services/{lookup,notes/build}/**/*.ts',
    ],
    plugins: { regexp },
    rules: { 'regexp/no-super-linear-backtracking': 'error', 'regexp/no-super-linear-move': 'error' },
  },
  // Type-aware promise checks for the app code: a floating or misused promise in an IPC handler or a click
  // handler loses its error. Tests and scripts are left out to keep lint fast.
  {
    files: ['src/**/*.{ts,tsx}'],
    languageOptions: { parserOptions: { projectService: true, tsconfigRootDir: import.meta.dirname } },
    rules: {
      '@typescript-eslint/no-floating-promises': 'error',
      '@typescript-eslint/no-misused-promises': 'error',
      '@typescript-eslint/await-thenable': 'error',
    },
  },
  {
    files: ['scripts/**/*.mjs'],
    languageOptions: {
      globals: { console: 'readonly', process: 'readonly', performance: 'readonly' },
    },
  },

  // Everywhere else (tests, scripts, config): the bans that are not about src. Blocks below replace this one for src/ and for tests/.
  {
    files: ['**/*.{ts,tsx,mjs}'],
    rules: { 'no-restricted-imports': importBans({ src: false }) },
  },

  // Tests make temp folders through tempDir() in tests/helpers/temp.ts, which removes them when the test file ends. A folder made with mkdtemp is
  // left behind and the temp folder grows without bound.
  {
    files: ['tests/**/*.{ts,tsx,mjs}'],
    ignores: ['tests/helpers/temp.ts'],
    rules: {
      'no-restricted-imports': importBans({
        src: false,
        paths: ['fs', 'node:fs', 'fs/promises', 'node:fs/promises'].map((name) => ({
          name,
          importNames: ['mkdtemp', 'mkdtempSync'],
          message: TEMP_MESSAGE,
        })),
      }),
      // A default or namespace import (`fs.mkdtempSync()`) reaches the same function by its property name.
      'no-restricted-properties': [
        'error',
        ...['mkdtemp', 'mkdtempSync'].map((property) => ({ property, message: TEMP_MESSAGE })),
      ],
    },
  },

  // The whole of src: the import bans of the app's own code, the properties and strings that reach raw IPC, and the consent key's name.
  // Blocks below that set these rules repeat them through the helpers.
  {
    files: ['src/**/*.{ts,tsx}'],
    rules: { 'no-restricted-imports': importBans() },
  },
  {
    files: ['src/**/*.{ts,tsx}'],
    ignores: ['src/main/services/notes/notes-usable.ts', 'src/main/services/account/account-token.ts'],
    rules: {
      'no-restricted-properties': propertyBans(MEDIA_CALLS), // media calls are the renderer's concern; the main process names them in its permission handlers
      'no-restricted-syntax': syntaxBans(),
    },
  },
  {
    files: ['src/main/services/notes/notes-usable.ts'],
    rules: {
      'no-restricted-properties': propertyBans(MEDIA_CALLS),
      'no-restricted-syntax': ['error', SYNTAX.accountSecret, SYNTAX.ipcMessage],
    },
  },
  {
    files: ['src/main/services/account/account-token.ts'],
    rules: {
      'no-restricted-properties': propertyBans(MEDIA_CALLS),
      'no-restricted-syntax': ['error', SYNTAX.consentLiteral, SYNTAX.ipcMessage],
    },
  },

  // An ipc file imports no other ipc file except the wrapper and the error type: shared instances come from services/registry.ts.
  // index.ts registers every area, so it is the one exception. meeting.ts is the one user of the real agreement wiring. ipc/handle.ts alone
  // may import ipcMain.
  {
    files: ['src/main/ipc/**/*.ts'],
    ignores: ['src/main/ipc/index.ts', 'src/main/ipc/meeting.ts'],
    rules: { 'no-restricted-imports': importBans({ patterns: [ipcSiblings] }) },
  },
  {
    files: ['src/main/ipc/meeting.ts'],
    rules: { 'no-restricted-imports': importBans({ allow: ['agreeDeps'], patterns: [ipcSiblings] }) },
  },
  {
    files: ['src/main/ipc/handle.ts'],
    rules: { 'no-restricted-imports': importBans({ allow: ['ipcMain'], patterns: [ipcSiblings] }) },
  },

  // services/ do not reach the windows. The composition files make the real dependencies of the meeting and notes services, which do.
  {
    files: ['src/main/services/**/*.ts'],
    ignores: ['src/main/services/llm/**', 'src/main/services/registry.ts', 'src/main/services/*/*-wiring.ts'],
    rules: {
      'no-restricted-imports': importBans({
        patterns: [
          {
            regex: '(^|/)windows(/|$)',
            message: 'services/ do not import windows/; services/registry.ts and services/*/*-wiring.ts do.',
          },
        ],
      }),
    },
  },
  // notes.ts is the one file that writes the consent record, through the key notes-usable.ts owns.
  {
    files: ['src/main/services/notes/notes.ts'],
    rules: {
      'no-restricted-imports': importBans({
        allow: ['consentKey'],
        patterns: [
          {
            regex: '(^|/)windows(/|$)',
            message: 'services/ do not import windows/; services/registry.ts and services/*/*-wiring.ts do.',
          },
        ],
      }),
    },
  },

  // mac-updates.ts is the one user of Electron's updater.
  {
    files: ['src/main/services/updates/mac-updates.ts'],
    rules: {
      'no-restricted-imports': importBans({
        allow: ['autoUpdater'],
        patterns: [
          {
            regex: '(^|/)windows(/|$)',
            message: 'services/ do not import windows/; services/registry.ts and services/*/*-wiring.ts do.',
          },
        ],
      }),
    },
  },

  // The account service and provider-context.ts are the only users of the account token.
  {
    files: ['src/main/services/account/**/*.ts', 'src/main/services/config/provider-context.ts'],
    rules: {
      'no-restricted-imports': importBans({
        allow: ['accountToken'],
        patterns: [
          {
            regex: '(^|/)windows(/|$)',
            message: 'services/ do not import windows/; services/registry.ts and services/*/*-wiring.ts do.',
          },
        ],
      }),
    },
  },

  // services/notes/build/: the notes build. It runs as a plain async job and, built, under plain Node in the smoke script, so it imports
  // neither Electron nor ipc/ nor windows/, and never the test doubles. It comes after the services/ block and replaces it for the folder.
  {
    files: ['src/main/services/notes/build/**/*.ts'],
    rules: {
      'no-restricted-imports': importBans({
        paths: [noElectron],
        patterns: [
          noElectronSubpaths,
          { regex: '(^|/)ipc(/|$)', message: 'services/notes/build/ does not import ipc/.' },
          { regex: '(^|/)windows(/|$)', message: 'services/notes/build/ does not import windows/.' },
        ],
      }),
    },
  },

  // brain/: plain TypeScript. No Electron, nothing from services/.
  {
    files: ['src/main/brain/**/*.ts'],
    rules: { 'no-restricted-imports': importBans({ paths: [noElectron], patterns: [noElectronSubpaths, noServices] }) },
  },

  // brain/understand, retrieve, answer, lookup: the reasoning layers. The brain bans repeat, and the file system is added to the banned paths.
  {
    files: ['src/main/brain/{understand,retrieve,answer,lookup}/**/*.ts'],
    rules: {
      'no-restricted-imports': importBans({ paths: [noElectron, ...noFs], patterns: [noElectronSubpaths, noServices] }),
    },
  },

  // brain/index/: the storage layer.
  {
    files: ['src/main/brain/index/**/*.ts'],
    rules: {
      'no-restricted-imports': importBans({
        paths: [noElectron],
        patterns: [
          noElectronSubpaths,
          noServices,
          {
            regex: '(^|/)(understand|retrieve|answer|lookup)(/|$)',
            message:
              'brain/index/ is the storage layer: it may not import brain/understand, brain/retrieve, brain/answer or brain/lookup. Shared types and pure helpers live in brain/model/.',
          },
        ],
      }),
    },
  },

  // brain/model/: the shared types and pure helpers of the brain. They import nothing from the brain's layers.
  {
    files: ['src/main/brain/model/**/*.ts'],
    rules: {
      'no-restricted-imports': importBans({
        paths: [noElectron, ...noFs],
        patterns: [
          noElectronSubpaths,
          {
            regex: '^\\.\\./(?!\\.\\./\\.\\./shared/)',
            message: 'brain/model/ may import only its own folder and shared/.',
          },
        ],
      }),
    },
  },

  // services/llm/: no Electron; only its own folder and shared/ (shared is three levels up). ai-sdk.ts is the one file that may import the AI SDK.
  {
    files: ['src/main/services/llm/**/*.ts'],
    ignores: ['src/main/services/llm/ai-sdk.ts'],
    rules: {
      'no-restricted-imports': importBans({
        paths: [noElectron],
        patterns: [
          noElectronSubpaths,
          {
            regex: '^\\.\\./(?!\\.\\./\\.\\./shared/)',
            message: 'services/llm/ may import only its own folder and shared/.',
          },
        ],
      }),
    },
  },
  {
    files: ['src/main/services/llm/ai-sdk.ts'],
    rules: {
      'no-restricted-imports': importBans({
        allow: ['aiSdk'],
        paths: [noElectron],
        patterns: [
          noElectronSubpaths,
          {
            regex: '^\\.\\./(?!\\.\\./\\.\\./shared/)',
            message: 'services/llm/ may import only its own folder and shared/.',
          },
        ],
      }),
    },
  },

  // Meeting files (T1, T10): no transcript is written, so no file system module, and nothing is sent anywhere but through the services that own the sockets.
  // These blocks set only the two rules below, so the import bans of the folder's own block stay.
  {
    files: MEETING_FILES,
    ignores: ['src/main/services/meeting/conversation-search.ts'],
    rules: { 'no-restricted-syntax': syntaxBans('fsModule') },
  },
  {
    files: ['src/main/services/meeting/conversation-search.ts'],
    rules: { 'no-restricted-syntax': syntaxBans('fsModuleBesidesExists') },
  },
  {
    files: [
      'src/main/services/meeting/meeting*.ts',
      'src/main/services/meeting/question-call.ts',
      'src/main/services/meeting/early-answer.ts',
      'src/main/services/meeting/open-piece.ts',
      'src/main/brain/meeting/**/*.ts',
      'src/main/ipc/meeting.ts',
    ],
    rules: {
      'no-restricted-globals': [
        'error',
        { name: 'fetch', message: 'A meeting file passes no turn to the network itself.' },
      ],
    },
  },

  // Renderers: shared/ only. They reach main through window.howdunnit. Capture calls live in the files that own them (see below).
  {
    files: ['src/renderer/**/*.{ts,tsx}'],
    rules: {
      'no-restricted-imports': importBans({
        paths: [noElectron],
        patterns: [
          noElectronSubpaths,
          { regex: '(^|/)(main|preload)(/|$)', message: 'Renderers may import only from shared/.' },
        ],
      }),
      'no-restricted-properties': propertyBans(),
      'no-restricted-syntax': syntaxBans(),
    },
  },
  {
    files: ['src/renderer/**/*.tsx'],
    rules: { 'no-restricted-syntax': syntaxBans('colourStyle', 'colourInStyleString') },
  },
  // The main window's page opens no audio and lists no devices except through its microphones module.
  {
    files: ['src/renderer/app/audio-test/microphones.ts'],
    rules: { 'no-restricted-properties': propertyBans(['enumerateDevices']) },
  },
  // Capture is opened in two files: the microphone and the loopback in audio-capture.ts, the stream read in pcm-capture.ts.
  {
    files: ['src/renderer/common/audio-capture.ts'],
    rules: { 'no-restricted-properties': propertyBans(['getUserMedia', 'getDisplayMedia']) },
  },
  {
    files: ['src/renderer/common/pcm-capture.ts'],
    rules: { 'no-restricted-properties': propertyBans(['createMediaStreamSource']) },
  },
  // The bar lists devices in these two files.
  {
    files: ['src/renderer/overlay/audio/meeting-capture.ts', 'src/renderer/overlay/hooks/useDeviceList.ts'],
    rules: { 'no-restricted-properties': propertyBans(['enumerateDevices']) },
  },
  // The bar's page is a separate trust boundary (T31): it imports nothing from the main window's folder. It comes after the renderer block and repeats its bans.
  {
    files: ['src/renderer/overlay/**/*.{ts,tsx}'],
    rules: {
      'no-restricted-imports': importBans({
        paths: [noElectron],
        patterns: [
          noElectronSubpaths,
          { regex: '(^|/)(main|preload)(/|$)', message: 'Renderers may import only from shared/.' },
          {
            regex: '^(\\.\\./)+app(/|$)',
            message: "The bar's page shares nothing with the main window's folder (T31).",
          },
        ],
      }),
    },
  },

  // The one renderer file that may name the preload API type, to declare window.howdunnit.
  { files: ['src/renderer/global.d.ts'], rules: { 'no-restricted-imports': 'off' } },

  // shared/: imports nothing from main, renderer or preload.
  {
    files: ['src/shared/**/*.ts'],
    rules: {
      'no-restricted-imports': importBans({
        allow: ['deepTypes'],
        paths: [noElectron],
        patterns: [
          noElectronSubpaths,
          {
            regex: '(^|/)(main|renderer|preload)(/|$)',
            message: 'shared/ must not import from main, renderer or preload.',
          },
        ],
      }),
    },
  },
);
