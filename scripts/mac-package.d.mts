/** Which ONNX runtime folders a build for `os` (`mac`, `win` or `linux`) and `arch` keeps. */
export function runtimeFoldersKept(patterns: readonly unknown[], os: string, arch: string): string[];
/** Arch, os and directory macros as electron-builder expands them for a target. */
export function expandPackPattern(pattern: string, os: string, arch: string): string;
/** Root `files` plus that platform's own `files`. */
export function platformPatterns(build: MacBuild | undefined, platformKey: string): unknown[];
/** Why `build.icon` cannot become a Mac icon, or an empty list. */
export function iconProblems(icon: unknown, dir: string): string[];
/** Why this build config cannot ship an unsigned arm64-only Mac package. An empty list means it can. */
export function macConfigProblems(build: MacBuild | undefined, dir?: string): string[];
/** The arch electron-builder passes, as its name. */
export function archName(arch: unknown): string;
/** Refuses a Mac package that is not arm64. Windows and Linux builds are left alone. */
export function assertMacPack(platform: unknown, arch: unknown): void;
/** electron-builder hook. */
export function beforePack(context: { electronPlatformName?: string; arch?: number } | undefined): Promise<void>;
/** XML plist text without the usage keys the app has no use for. */
export function withoutUnusedUsageKeys(plistText: string): string;
/** electron-builder hook: takes those keys out of the packed Mac app and its helpers. */
export function afterPack(context: {
  electronPlatformName?: string;
  appOutDir: string;
  packager: { appInfo: { productFilename: string } };
}): Promise<void>;
/** Missing or blank usage strings in `plutil -p` output or an XML Info.plist. */
export function usageProblems(plistText: string): string[];
/** `lipo -archs` or `file` output that is not arm64 alone. */
export function archProblems(toolOutput: string): string[];
/** One arm64 dmg, one arm64 zip (the free app's names, or with `paid` the paid app's), no other-arch product. */
export function artifactProblems(names: readonly string[], options?: { paid?: boolean }): string[];
/** A non-empty mac-x64, mac-universal or mac-ia32 directory under `dir`. */
export function foreignOutputProblems(dir: string): string[];
/** Paths in an asar that must not ship. */
export function asarLeakProblems(entries: readonly string[]): string[];
/** File paths in an asar, from its header. */
export function listAsarEntries(file: string): string[];
/** Why an unpacked `napi-v6` tree is not a darwin arm64 runtime. Empty when it is only that runtime. */
export function darwinOnnxProblems(napiDir: string): string[];
/** Files under an unpacked napi-v6 tree, relative to it. */
export function onnxFiles(napiDir: string): string[];
/** Print the onnx files inside an unpacked Mac app. */
export function logOnnx(appDir: string): void;
/** What is wrong with an unpacked `.app`. With `paid`, also its identity and which build it holds. */
export function macAppProblems(appDir: string, options?: { paid?: boolean }): string[];
/** `.app` directories under `dir`. */
export function appBundles(dir: string): string[];
/** The release directory's dmg, zip and the app inside the arm64 zip. */
export function releaseProblems(dir: string, options?: { paid?: boolean }): string[];
export function parseMacArgs(argv: readonly string[]): {
  app: string | undefined;
  release: string | undefined;
  paid?: boolean;
};

export type MacBuild = {
  files?: unknown;
  beforePack?: unknown;
  afterPack?: unknown;
  artifactName?: unknown;
  extraResources?: unknown;
  mac?: {
    target?: unknown;
    icon?: unknown;
    category?: unknown;
    identity?: unknown;
    hardenedRuntime?: unknown;
    gatekeeperAssess?: unknown;
    defaultArch?: unknown;
    extendInfo?: Record<string, unknown>;
    files?: unknown;
  };
  win?: { target?: unknown; files?: unknown };
  linux?: { target?: unknown; files?: unknown };
};
