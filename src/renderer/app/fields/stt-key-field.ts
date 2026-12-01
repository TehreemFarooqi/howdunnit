import { STT_SPECS } from '../../../shared/stt-providers';

/**
 * Whether the speech provider with this id has a key field. Read from the shipped spec, which is there on the first render, so the field
 * exists when a request to focus it arrives (Start meeting without a key). An id with no spec, such as the end-to-end run's fake, has none.
 */
export function sttNeedsKeyField(id: string): boolean {
  return STT_SPECS.find((s) => s.id === id)?.needsKey ?? false;
}
