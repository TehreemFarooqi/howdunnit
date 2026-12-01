import React from 'react';

/** The evidence-tent mark. Paths copied from design-system/assets/Logo/mark-green.svg; fill comes from `.hd-logo__mark path`. */
export function Logo({ wordmark = false, size = 22 }: { wordmark?: boolean; size?: number }): React.JSX.Element {
  return (
    <span className="hd-logo">
      <svg className="hd-logo__mark" viewBox="0 0 100 100" width={size} height={size} aria-hidden="true">
        <path d="M13.3 9.8 L37.96 12.78 A8.5 8.5 0 0 0 54.84 14.82 L79.5 17.8 L66.1 90.3 L0 76.9 Z" />
        <path d="M81.3 17.8 L100 74.8 L72 69.8 Z" />
      </svg>
      {wordmark ? <span className="hd-logo__word">howdunnit</span> : null}
    </span>
  );
}
