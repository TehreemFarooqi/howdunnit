/** The part of `document` the poll needs. */
export interface VisibilitySource {
  hidden: boolean;
  addEventListener(type: 'visibilitychange', listener: () => void): void;
  removeEventListener(type: 'visibilitychange', listener: () => void): void;
}

/**
 * Calls `fn` now and then every `ms` while the window is shown. Nothing runs while it is hidden; it reads once at once when it shows
 * again. Returns the function that stops it and removes the listener.
 */
export function pollWhileVisible(fn: () => void, ms: number, doc: VisibilitySource = document): () => void {
  let timer: ReturnType<typeof setInterval> | null = null;
  const start = (): void => {
    if (timer === null) timer = setInterval(fn, ms);
  };
  const stop = (): void => {
    if (timer !== null) clearInterval(timer);
    timer = null;
  };
  const onVisibility = (): void => {
    if (doc.hidden) {
      stop();
    } else {
      fn();
      start();
    }
  };
  if (!doc.hidden) {
    fn();
    start();
  }
  doc.addEventListener('visibilitychange', onVisibility);
  return () => {
    stop();
    doc.removeEventListener('visibilitychange', onVisibility);
  };
}
