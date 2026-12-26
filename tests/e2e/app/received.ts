// What the stand-in models were sent in the end-to-end build, so a test can assert what left the app. Read it from the main
// process: app.evaluate(() => globalThis.__howdunnitReceived).

export interface Received {
  /** Which stand-in was asked: the writer of a preparation, or an answering provider. */
  by: 'writer' | 'answer';
  provider: string;
  /** Everything the model would have read, instructions first. */
  text: string;
}

export const received: Received[] = [];
