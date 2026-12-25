export type FactKind =
  | 'unused'
  | 'offered'
  | 'no-effect'
  | 'flag'
  | 'environment'
  | 'switch'
  | 'field'
  | 'setting'
  | 'schedule'
  | 'job'
  | 'command'
  | 'image'
  | 'version';

/** Something a program read out of a file, with the line it stands on. */
export interface Fact {
  kind: FactKind;
  text: string;
  rel: string;
  line: number;
  /** For an unused name: what it names. */
  what?: 'setting' | 'function' | 'constant';
  /** What the fact is about, where it depends on more than its own file, so nothing has to be read out of the sentence. */
  name?: string;
}
