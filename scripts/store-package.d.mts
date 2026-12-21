/** The tile images the MSIX manifest names (build/appx/), at their scale-100 size. */
export const APPX_TILES: Record<string, { width: number; height: number }>;
/** Sizes of the small app icon in its unplated forms, which Windows draws without an accent-coloured plate. */
export const UNPLATED_SIZES: number[];
/** electron-builder config for the Store MSIX, made from the free app's `build` config. Throws when an identity variable is missing. */
// eslint-disable-next-line @typescript-eslint/no-explicit-any
export function storeConfig(build: any, pkg: { name: string }, env: Record<string, string | undefined>): any;
