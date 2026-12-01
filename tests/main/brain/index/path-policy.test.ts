import { describe, expect, it } from 'vitest';
import { pathVerdicts } from '../../../../src/main/brain/index/path-policy';
import { userExcluder } from '../../../../src/main/brain/index/repo';
import { SECRET_SHAPES } from '../../../helpers/secret-shapes';

describe('pathVerdicts', () => {
  const none = (): boolean => false;
  it('gives each path the first rule that refuses it, in the skip-count order', async () => {
    const shape = SECRET_SHAPES.npmToken;
    const v = await pathVerdicts(
      [`src/${shape}/a.ts`, '.env', 'private/notes.md', 'src/ok.ts'],
      userExcluder(['private']),
    );
    expect(v).toEqual(['secret-path', 'secret-file', 'excluded-by-you', 'ok']);
  });
  it('refuses a path whose only credential is in a file name', async () => {
    expect(await pathVerdicts([`docs/${SECRET_SHAPES.slackToken}.md`], none)).toEqual(['secret-path']);
  });
  it('refuses a path whose credential was already replaced by a redaction marker', async () => {
    expect(await pathVerdicts(['src/[REDACTED:npm-token]/inner.ts'], none)).toEqual(['secret-path']);
  });
  it('refuses a path with a marker whose id has digits, such as a secretlint id', async () => {
    expect(await pathVerdicts(['src/[REDACTED:1password]/inner.ts'], none)).toEqual(['secret-path']);
  });
  it('keeps the order and length of its input, duplicates included', async () => {
    expect(await pathVerdicts(['a.ts', 'a.ts', '.env'], none)).toEqual(['ok', 'ok', 'secret-file']);
  });
});
