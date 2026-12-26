import { describe, expect, it } from 'vitest';
import { cutChapter } from '../../../../../src/main/brain/understand/guide/passages';

const long = (word: string, n: number) =>
  Array.from({ length: n }, (_, i) => `The ${word} number ${i} is moved on.`).join(' ');

describe('cutting a chapter into passages', () => {
  it('keeps the line that says what a list lists with every piece of the list', () => {
    const list = Array.from({ length: 30 }, (_, i) => `- belt ${i} carries parcels to the dock`).join('\n');
    const cuts = cutChapter('Belts', `The belts of the hall:\n\n${list}`);
    expect(cuts.length).toBeGreaterThan(1);
    for (const c of cuts) {
      expect(c.text).toContain('The belts of the hall:');
      expect(c.head).toBe('Belts');
      expect(c.text.length).toBeLessThanOrEqual(900);
    }
  });

  it('gives each entry with a heading its own passage and names it in the head', () => {
    const cuts = cutChapter('Belts', '### Fast\nIt runs.\n\n### Belts > Slow\nIt walks.');
    expect(cuts).toEqual([
      { head: 'Belts > Fast', text: 'It runs.' },
      { head: 'Belts > Slow', text: 'It walks.' },
    ]);
  });

  it('splits a long paragraph at sentences and repeats its bold first words', () => {
    const cuts = cutChapter('Belts', `**Stops.** ${long('parcel', 60)}`);
    expect(cuts.length).toBeGreaterThan(1);
    expect(cuts[1].text.startsWith('Stops, continued.')).toBe(true);
  });

  it('cuts a chapter built to be large in bounded time', () => {
    const t0 = performance.now();
    cutChapter('(((', `${'\n'.repeat(200_000)}x${' '.repeat(200_000)}y\n\n### ${'z '.repeat(50_000)}`);
    cutChapter('Belts', Array.from({ length: 20_000 }, (_, i) => `- item ${i}`).join('\n'));
    expect(performance.now() - t0).toBeLessThan(3000);
  });
});
