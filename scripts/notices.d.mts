// Types for notices.mjs, which tests and electron.vite.config.ts import; keep in step with that file.
export interface ShippedModel {
  name: string;
  source: string;
  license: string;
  /** Folder holding the model's LICENSE file, relative to the root. */
  dir: string;
}

export interface ShippedFont {
  family: string;
  /** The font file's name in the fonts folder. */
  file: string;
  license: string;
  copyright: string;
  /** Licence text file, relative to the root. */
  licenseFile: string;
}

export interface GrammarAttribution {
  source: string;
  builtFrom: string;
  license: string;
  copyright: string;
}

export interface GrammarNotices {
  /** The build-time package the grammar files are copied from. */
  package: { name: string; version: string; source: string; license: string; copyright: string };
  /** By grammar id, as in grammars.json. */
  grammars: Record<string, GrammarAttribution>;
}

export const GRAMMAR_NOTICES: GrammarNotices;
export const SHIPPED_MODELS: ShippedModel[];
export const SHIPPED_FONTS: ShippedFont[];
/** The folder of the shipped font files, relative to the root. */
export const FONTS_DIR: string;

export function generateNotices(options: {
  root: string;
  linguistSource: string;
  fallbacks?: { name: string; version: string; license: string; reason?: string; holder?: string }[];
  models?: ShippedModel[];
  fonts?: ShippedFont[];
  /** A folder of font files; generation stops when it holds one that `fonts` does not name. */
  fontsDir?: string;
  grammars?: GrammarNotices;
  /** Installed production packages, "name@version" to install folder; found with `npm ls` in root when left out. */
  packages?: Map<string, string>;
}): string;

/** The file whose licence notice is carried into the notices. */
export const LINGUIST_SOURCE: string;
