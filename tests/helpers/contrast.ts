/** WCAG contrast arithmetic, shared by the stylesheet tests and the focus test of the running app. */

export const rgb = (hex: string): number[] => [1, 3, 5].map((i) => parseInt(hex.slice(i, i + 2), 16));

export const lum = (c: number[]): number => {
  const [r, g, b] = c.map((v) => {
    const x = v / 255;
    return x <= 0.04045 ? x / 12.92 : ((x + 0.055) / 1.055) ** 2.4;
  });
  return 0.2126 * r! + 0.7152 * g! + 0.0722 * b!;
};

export const ratio = (a: number[], b: number[]): number =>
  (Math.max(lum(a), lum(b)) + 0.05) / (Math.min(lum(a), lum(b)) + 0.05);

export interface Colour {
  /** 0 to 255 per channel. */
  rgb: number[];
  /** 0 to 1. */
  alpha: number;
}

/** A colour as Chromium reports it from getComputedStyle: `rgb(...)`, `rgba(...)`, or `color(srgb r g b / a)` with 0 to 1 channels. Null for anything else. */
export function parseColour(text: string): Colour | null {
  const t = text.trim();
  const legacy =
    /^rgba?\(\s*([\d.]+)\s*,\s*([\d.]+)\s*,\s*([\d.]+)\s*(?:,\s*([\d.]+)\s*)?\)$/.exec(t) ??
    /^rgba?\(\s*([\d.]+)\s+([\d.]+)\s+([\d.]+)\s*(?:\/\s*([\d.]+%?)\s*)?\)$/.exec(t);
  if (legacy) return { rgb: [Number(legacy[1]), Number(legacy[2]), Number(legacy[3])], alpha: alphaOf(legacy[4]) };
  const srgb = /^color\(\s*srgb\s+([\d.]+)\s+([\d.]+)\s+([\d.]+)\s*(?:\/\s*([\d.]+%?)\s*)?\)$/.exec(t);
  if (srgb)
    return { rgb: [Number(srgb[1]), Number(srgb[2]), Number(srgb[3])].map((v) => v * 255), alpha: alphaOf(srgb[4]) };
  return null;
}

function alphaOf(raw: string | undefined): number {
  if (raw === undefined) return 1;
  return raw.endsWith('%') ? Number(raw.slice(0, -1)) / 100 : Number(raw);
}

/** `top` laid over `under`. */
export function over(top: Colour, under: Colour): Colour {
  const a = top.alpha + under.alpha * (1 - top.alpha);
  if (a === 0) return { rgb: [0, 0, 0], alpha: 0 };
  return { rgb: top.rgb.map((v, i) => (v * top.alpha + under.rgb[i]! * under.alpha * (1 - top.alpha)) / a), alpha: a };
}
