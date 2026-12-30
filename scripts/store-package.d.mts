/** The tile images the MSIX manifest names (build/appx/), at their scale-100 size. */
export const APPX_TILES: Record<string, { width: number; height: number }>;
/** Sizes of the small app icon in its unplated forms, which Windows draws without an accent-coloured plate. */
export const UNPLATED_SIZES: number[];
/** electron-builder config for the Store MSIX, made from the free app's `build` config. Throws when an identity variable is missing. */
// eslint-disable-next-line @typescript-eslint/no-explicit-any
export function storeConfig(build: any, pkg: { name: string }, env: Record<string, string | undefined>): any;
/** electron-builder config for the paid Mac package, or its test copy, made from the free app's `build` config. */
export function macAccountConfig(
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  build: any,
  pkg: { name: string },
  options?: { testCopy?: boolean },
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
): any;
/** The archs to pack a Mac app for: arm64, the only one. Throws on any other. */
export function macArchs(args: readonly string[]): string[];
/** Whether this Mac pack is signed for testing. Throws beside anything a release is signed or notarized with. */
export function testSigning(env: Record<string, string | undefined>): boolean;
/** Whether this Mac pack is a test copy. Throws beside anything a release is signed or notarized with. */
export function testCopy(env: Record<string, string | undefined>): boolean;
/** The release entitlements plus what a test certificate needs. */
export function withTestEntitlements(plist: string): string;

/** The other update address a Mac pack is built to ask, or null; refused beside what a release has. */
export function updatesAddress(env: Record<string, string | undefined>): string | null;
/** `env` without the certificate and Apple's keys. */
export function withoutSigningSecrets(env: Record<string, string | undefined>): Record<string, string | undefined>;
/** What the command line asks for. Throws on flags that do not go together, or a build alone beside a signing secret. */
export function packSteps(
  argv: readonly string[],
  env: Record<string, string | undefined>,
): { mac: boolean; build: boolean; pack: boolean; archs: string[] };
/** The parts of a build that are not in `root`, as paths from it. */
export function missingBuild(root: string): string[];
