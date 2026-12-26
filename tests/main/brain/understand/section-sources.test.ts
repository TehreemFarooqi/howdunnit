import { describe, expect, it } from 'vitest';
import { buildEvidence } from '../../../../src/main/brain/retrieve/evidence';
import { PAGE_HEADINGS } from '../../../../src/main/brain/understand/page-text';
import type { NoteLink, NoteNode } from '../../../../src/main/brain/model/note';
import type { SearchHit } from '../../../../src/main/brain/types';
import type { Reference } from '../../../../src/shared/types';

const note = (links: NoteNode['links']): NoteNode => ({
  id: 'billing',
  kind: 'feature',
  parent: null,
  title: 'Billing',
  text: `Bills a customer once a month.\n\n${PAGE_HEADINGS.how}\nIt adds up the invoices.\n\n${PAGE_HEADINGS.setsUp}\nIt reads the invoice day.\n\n${PAGE_HEADINGS.dependsOn}\nIt depends on mail.`,
  links,
  related: [],
  history: [],
  status: 'current',
  model: 'm',
  updatedAt: Date.UTC(2026, 10, 25),
  staleAt: null,
});

const filesBySection = (n: NoteNode): Record<string, string[] | undefined> => {
  const ev = buildEvidence([], {
    projectDir: '/p',
    sessionTitle: () => undefined,
    notes: { system: null, features: [n] },
  });
  const out: Record<string, string[] | undefined> = {};
  for (const doc of ev.documents)
    for (const b of doc.blocks) {
      const r = ev.references[b.id] as Extract<Reference, { kind: 'note' }>;
      const heading = /## [^\n]+/.exec(b.text)?.[0] ?? 'lead';
      out[heading] = r.files;
    }
  return out;
};

describe('a cited section gives the files of its own part', () => {
  it('gives each section only the files linked to it, and none to a section with no links', () => {
    const got = filesBySection(
      note([
        { path: 'src/billing.ts', start: 1, end: 5, section: PAGE_HEADINGS.how },
        { path: 'config/app.json', start: 1, end: 2, section: PAGE_HEADINGS.setsUp },
        { path: 'src/billing.ts', start: 1, end: 5, section: '' },
      ]),
    );
    expect(got.lead).toEqual(['src/billing.ts']);
    expect(got[PAGE_HEADINGS.how]).toEqual(['src/billing.ts']);
    expect(got[PAGE_HEADINGS.setsUp]).toEqual(['config/app.json']);
    expect(got[PAGE_HEADINGS.dependsOn]).toBeUndefined();
  });

  it('does not admit a link without its section', () => {
    // @ts-expect-error a stored link always names the part it backs
    const bare: NoteLink = { path: 'src/billing.ts', start: 1, end: 5 };
    expect(Object.keys(bare)).not.toContain('section');
  });
});

describe('a cited commit gives the files it changed', () => {
  const SHA = 'a1b2c3d4e5f60718293a4b5c6d7e8f9012345678';
  const hit: SearchHit = {
    kind: 'commit',
    source: 'git',
    locator: SHA,
    ts: Date.UTC(2026, 9, 28),
    text: 'Replace the Redis queue with Postgres',
    score: 1,
  } as SearchHit;

  it('carries the files the caller says the commit changed, at most twelve', () => {
    const many = Array.from({ length: 15 }, (_, i) => `src/f${i}.ts`);
    const ev = buildEvidence([hit], {
      projectDir: '/p',
      sessionTitle: () => undefined,
      commitFiles: (sha) => (sha === SHA ? many : []),
    });
    const ref = Object.values(ev.references)[0] as Extract<Reference, { kind: 'history' }>;
    expect(ref.kind).toBe('history');
    expect(ref.files).toEqual(many.slice(0, 12));
  });

  it('carries none when the caller gives no lookup or the commit has no files left', () => {
    const none = buildEvidence([hit], { projectDir: '/p', sessionTitle: () => undefined });
    expect((Object.values(none.references)[0] as { files?: string[] }).files).toBeUndefined();
    const empty = buildEvidence([hit], {
      projectDir: '/p',
      sessionTitle: () => undefined,
      commitFiles: () => [],
    });
    expect((Object.values(empty.references)[0] as { files?: string[] }).files).toBeUndefined();
  });
});
