import type React from 'react';
import { useEffect, useRef } from 'react';

export interface DismissTarget {
  addEventListener(type: 'mousedown' | 'keydown', listener: (e: Event) => void): void;
  removeEventListener(type: 'mousedown' | 'keydown', listener: (e: Event) => void): void;
}

export interface DismissOptions {
  /** What a press inside does not dismiss (the panel and the button that opened it), read at the moment of the press. */
  inside: () => ReadonlyArray<{ contains(node: Node): boolean } | null | undefined>;
  /** Escape dismisses too. */
  escape: boolean;
  onDismiss: () => void;
}

/** Listens on the document for a press outside and, when asked, Escape. Returns the function that stops listening. */
export function listenForDismiss(doc: DismissTarget, o: DismissOptions): () => void {
  const press = (e: Event): void => {
    const t = e.target as Node | null;
    if (t && o.inside().some((el) => el?.contains(t))) return;
    o.onDismiss();
  };
  const key = (e: Event): void => {
    if ((e as KeyboardEvent).key === 'Escape') o.onDismiss();
  };
  doc.addEventListener('mousedown', press);
  if (o.escape) doc.addEventListener('keydown', key);
  return () => {
    doc.removeEventListener('mousedown', press);
    if (o.escape) doc.removeEventListener('keydown', key);
  };
}

/** The same, for the life of a component, while `enabled` (default true). `onDismiss` and `inside` are read fresh at each event. */
export function useDismiss(
  onDismiss: () => void,
  o: { inside: ReadonlyArray<React.RefObject<HTMLElement | null> | undefined>; escape: boolean; enabled?: boolean },
): void {
  const latest = useRef({ onDismiss, inside: o.inside });
  latest.current = { onDismiss, inside: o.inside };
  const enabled = o.enabled ?? true;
  useEffect(
    () =>
      enabled
        ? listenForDismiss(document, {
            inside: () => latest.current.inside.map((r) => r?.current),
            escape: o.escape,
            onDismiss: () => latest.current.onDismiss(),
          })
        : undefined,
    [enabled, o.escape],
  );
}
