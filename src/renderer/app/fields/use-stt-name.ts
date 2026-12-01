import { useEffect, useState } from 'react';
import { STT_SPECS } from '../../../shared/stt-providers';

/** The name for a provider id: main's, else the spec of that id, else the id itself, so a sentence never names another provider. */
export function sttNameFor(providerId: string, names: Record<string, string>): string {
  return names[providerId] ?? STT_SPECS.find((s) => s.id === providerId)?.name ?? providerId;
}

/** The name sentences use for the speech provider with this id: its spec's until main has said what the one in use is called. */
export function useSttName(providerId: string): string {
  const [names, setNames] = useState<Record<string, string>>({});
  useEffect(() => {
    let live = true;
    void window.howdunnit
      .providersList()
      .then((p) => {
        if (live) setNames(Object.fromEntries(p.stt.map((s) => [s.id, s.name])));
      })
      // Without main's answer the spec's name stays, so a sentence still reads.
      .catch(() => undefined);
    return () => {
      live = false;
    };
  }, []);
  return sttNameFor(providerId, names);
}
