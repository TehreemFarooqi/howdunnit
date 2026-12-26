/** One sentence about some lines of a file, with the questions those lines answer. `program` ones are worked out without a model. */
export interface Entry {
  rel: string;
  l0: number;
  l1: number;
  says: string;
  asks: string[];
  how: 'model' | 'program';
}
