// The meeting bar's two controls. The stored setting allows opacity 0.2 to 1 (the stored schema);
// the control runs from 55 to 100 percent in steps of one percent. A stored value below the control's minimum is
// shown at the minimum; nothing is written until the user releases the control, and then the shown value is written.

export const OPACITY_MIN = 0.55;
export const OPACITY_MAX = 1;
export const OPACITY_STEP = 0.01;
export const FONT_MIN = 8;
export const FONT_MAX = 32;
export const FONT_STEP = 1;

/** The stored opacity as the control shows it: inside the control's range. */
export function opacityShown(stored: number): number {
  if (!Number.isFinite(stored)) return OPACITY_MAX;
  return roundOpacity(Math.min(OPACITY_MAX, Math.max(OPACITY_MIN, stored)));
}

/** Two decimals, so 0.7000000001 from a slider is stored as 0.7. */
export function roundOpacity(v: number): number {
  return Math.round(v * 100) / 100;
}

export function formatPercent(v: number): string {
  return `${Math.round(v * 100)}%`;
}

/** The stored text size as a whole number inside the allowed range. */
export function clampFontSize(v: number): number {
  if (!Number.isFinite(v)) return FONT_MIN;
  return Math.min(FONT_MAX, Math.max(FONT_MIN, Math.round(v)));
}

export function formatPixels(v: number): string {
  return `${Math.round(v)} px`;
}

/** The settings patch for a released opacity value: rounded and kept inside the control's range. */
export function opacityPatch(v: number): { overlay: { opacity: number } } {
  return { overlay: { opacity: opacityShown(roundOpacity(v)) } };
}

/** The settings patch for a released text size: a whole number inside the allowed range. */
export function fontSizePatch(v: number): { overlay: { fontSize: number } } {
  return { overlay: { fontSize: clampFontSize(v) } };
}

/** The two look controls, the same in Settings and in the bar's menu: words, bounds and how the value reads. */
export const OPACITY_RANGE = {
  label: 'Opacity',
  testId: 'bar-opacity',
  min: OPACITY_MIN,
  max: OPACITY_MAX,
  step: OPACITY_STEP,
  format: formatPercent,
} as const;
export const FONT_SIZE_RANGE = {
  label: 'Answer text size',
  testId: 'bar-font-size',
  min: FONT_MIN,
  max: FONT_MAX,
  step: FONT_STEP,
  format: formatPixels,
} as const;
