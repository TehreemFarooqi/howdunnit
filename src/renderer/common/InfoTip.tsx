import React, { useId } from 'react';
import { Icon } from './design/Icon';

/**
 * An info icon beside a label. The longer explanation is the button's description (so a screen reader reads it) and is
 * shown beside the icon while the pointer is over it or it has focus (the rules are in app.css).
 */
export function InfoTip({ label, text }: { label: string; text: string }): React.JSX.Element {
  const id = useId();
  return (
    <span className="hd-infotip">
      <button type="button" className="hd-infotip__btn" aria-label={`More about ${label}`} aria-describedby={id}>
        <Icon name="info" size={16} />
      </button>
      <span id={id} role="tooltip" className="hd-infotip__bubble body-s">
        {text}
      </span>
    </span>
  );
}
