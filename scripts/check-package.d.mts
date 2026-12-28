// Types for check-package.mjs, which tests import; keep in step with that file.
/** What is wrong with the unpacked app in `dir`: an empty list when it is as it should be.
 *  `arch` is the `--arch=` override (`x64` or `arm64`); omit it to infer the arch.
 *  `platform` is `win32`, `darwin` or `linux`; omit it to check a Windows package. */
export function checkPackage(dir: string, arch?: string, platform?: string): string[];
/** What is wrong with the fuses of the packed program in `dir`: an empty list when they are as they should be.
 *  `platform` is `win32`, `darwin` or `linux`; omit it to check a Windows package. */
export function checkFuses(dir: string, platform?: string): string[];
/** The `--arch=` value from the command line, or undefined when the flag was omitted. */
export function readArchOption(argv: readonly string[]): string | undefined;
/** The `--platform=` value from the command line, or undefined when the flag was omitted. */
export function readPlatformOption(argv: readonly string[]): string | undefined;
/** The folder, `--arch=` and `--platform=` on the command line. Any other `--` flag is refused.
 *  `platform` is omitted when the flag was omitted. */
export function parseArgs(argv: readonly string[]): {
  folder: string | undefined;
  arch: string | undefined;
  platform?: string;
};
