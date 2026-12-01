/**
 * An error whose message is written for the person using the app: short, fixed wording that names no path, key or
 * system detail. handle() passes the message of this class to the window and replaces every other error with a
 * generic one, so raw Node, Electron or provider text can never reach a renderer.
 */
export class UserFacingError extends Error {
  constructor(message: string, options?: ErrorOptions) {
    super(message, options);
    this.name = 'UserFacingError';
  }
}

/** The folder read ended because the user stopped it. Decided by this class, never by the words of the message; it is not a failure. */
export class IndexCancelledError extends UserFacingError {
  constructor() {
    super('Indexing cancelled.');
    this.name = 'IndexCancelledError';
  }
}
