import React from 'react';

export type IconName =
  | 'mic'
  | 'mic-off'
  | 'speaker'
  | 'speaker-off'
  | 'settings'
  | 'more'
  | 'close'
  | 'back'
  | 'folder'
  | 'refresh'
  | 'copy'
  | 'chevron-down'
  | 'grip'
  | 'collapse'
  | 'expand'
  | 'eye-off'
  | 'sun'
  | 'moon'
  | 'stop'
  | 'external'
  | 'info'
  | 'thumb-up'
  | 'thumb-down'
  | 'check';

const MIC = (
  <>
    <rect x="9" y="3" width="6" height="11" />
    <path d="M5 11v1a7 7 0 0 0 14 0v-1M12 19v2" />
  </>
);

const THUMB = (
  <>
    <path d="M3 11h4v9H3z" />
    <path d="M7 12l4-8h1.5a1.5 1.5 0 0 1 1.5 1.5V10h6l-1.5 9H7" />
  </>
);

const SPEAKER = (
  <>
    <path d="M4 9h4l5-4v14l-5-4H4z" />
    <path d="M16.5 9a4.5 4.5 0 0 1 0 6M19 6.5a8 8 0 0 1 0 11" />
  </>
);

/** Simple strokes on the 24 grid, drawn for this app. Stroke only, so colour follows `currentColor`. */
const SHAPES: Record<IconName, React.ReactNode> = {
  mic: MIC,
  'mic-off': (
    <>
      {MIC}
      <path d="M4 4L20 20" />
    </>
  ),
  speaker: SPEAKER,
  'speaker-off': (
    <>
      {SPEAKER}
      <path d="M4 4L20 20" />
    </>
  ),
  settings: (
    <>
      <path d="M3 7h11M18 7h3M3 17h3M10 17h11" />
      <rect x="14" y="5" width="4" height="4" />
      <rect x="6" y="15" width="4" height="4" />
    </>
  ),
  more: (
    <>
      <rect x="11" y="4" width="2" height="2" />
      <rect x="11" y="11" width="2" height="2" />
      <rect x="11" y="18" width="2" height="2" />
    </>
  ),
  close: <path d="M5 5L19 19M19 5L5 19" />,
  back: <path d="M19 12H5M11 6L5 12l6 6" />,
  folder: <path d="M3 6h7l2 2h9v11H3z" />,
  refresh: <path d="M19 12a7 7 0 1 1-2.05-4.95M19 4v4h-4" />,
  copy: (
    <>
      <rect x="8" y="8" width="12" height="12" />
      <path d="M4 16V4h12" />
    </>
  ),
  'chevron-down': <path d="M6 9l6 6 6-6" />,
  grip: <path d="M8 6h2M14 6h2M8 12h2M14 12h2M8 18h2M14 18h2" />,
  collapse: <path d="M20 4l-6 6M14 5v5h5M4 20l6-6M5 14h5v5" />,
  expand: <path d="M14 10l6-6M15 4h5v5M10 14l-6 6M4 15v5h5" />,
  'eye-off': (
    <>
      <path d="M3 12c3-5 15-5 18 0-3 5-15 5-18 0z" />
      <circle cx="12" cy="12" r="2.5" />
      <path d="M4 4L20 20" />
    </>
  ),
  sun: (
    <>
      <circle cx="12" cy="12" r="4" />
      <path d="M12 3v2.5M12 18.5v2.5M3 12h2.5M18.5 12h2.5M5.6 5.6l1.8 1.8M16.6 16.6l1.8 1.8M18.4 5.6l-1.8 1.8M7.4 16.6l-1.8 1.8" />
    </>
  ),
  moon: <path d="M20 14.5A8 8 0 0 1 9.5 4 8 8 0 1 0 20 14.5z" />,
  stop: <rect x="6" y="6" width="12" height="12" />,
  external: <path d="M10 5H5v14h14v-5M13 4h7v7M20 4l-9 9" />,
  info: (
    <>
      <circle cx="12" cy="12" r="9" />
      <path d="M12 11v6M12 7v1" />
    </>
  ),
  check: <path d="M5 12.5l4.5 4.5L19 7" />,
  'thumb-up': THUMB,
  'thumb-down': <g transform="translate(0 24) scale(1 -1)">{THUMB}</g>,
};

export function Icon({ name, size = 20, title }: { name: IconName; size?: number; title?: string }): React.JSX.Element {
  const a11y = title ? { role: 'img', 'aria-label': title } : { 'aria-hidden': true as const };
  return (
    <svg
      viewBox="0 0 24 24"
      width={size}
      height={size}
      fill="none"
      stroke="currentColor"
      strokeWidth={1.5}
      strokeLinecap="square"
      strokeLinejoin="miter"
      {...a11y}
    >
      {SHAPES[name]}
    </svg>
  );
}

// Path data copied from design-system/assets/Marker/tick.svg and cross.svg.
const MARKS = {
  tick: { viewBox: '0 0 120 100', d: 'M18 54 L44 80 L102 18' },
  cross: { viewBox: '0 0 120 120', d: 'M22 26 C 48 52, 72 74, 98 96 M96 24 C 70 50, 48 70, 24 94' },
} as const;

/**
 * The tick or cross. A tick is a green badge (a filled rounded shape in the accent with the tick in the ink that sits on green); a cross is red and goes with an error message.
 * Colours are set by `.hd-mark--tick` and `.hd-mark--cross` in base.css. `size` is the height.
 */
export function Mark({ kind, size = 18 }: { kind: 'tick' | 'cross'; size?: number }): React.JSX.Element {
  const m = MARKS[kind];
  const [w, h] = m.viewBox.split(' ').slice(2).map(Number);
  const classes = `hd-mark hd-mark--${kind}${size >= 32 ? ' hd-mark--lg' : ''}`;
  return (
    <svg
      className={classes}
      viewBox={m.viewBox}
      width={Math.round((size * w) / h)}
      height={size}
      fill="none"
      aria-hidden="true"
    >
      {kind === 'tick' && <rect x="0" y="0" width="120" height="100" rx="18" />}
      <path transform={kind === 'tick' ? 'translate(60 50) scale(0.8) translate(-60 -50)' : undefined} d={m.d} />
    </svg>
  );
}
