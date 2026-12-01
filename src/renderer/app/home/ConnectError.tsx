import React from 'react';
import { Mark } from '../../common/design/Icon';

/** Why connecting a project failed: an alert with the cross, drawn beside the control that caused it. */
export function ConnectError({ message }: { message: string }): React.JSX.Element {
  return (
    <p className="hd-error home__error" role="alert" data-testid="connect-error">
      <Mark kind="cross" size={14} />
      <span className="home__error-text">{message}</span>
    </p>
  );
}
