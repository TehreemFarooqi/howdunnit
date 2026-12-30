import { describe, expect, it } from 'vitest';
import { updatesUrlFor } from '../../src/shared/updates-url';

describe('the update address a build bakes in', () => {
  it('is the fixed address for the paid build when none is named', () => {
    expect(updatesUrlFor('store', undefined)).toBe('https://downloads.howdunnit.com/mac/releases.json');
    expect(updatesUrlFor('store', '')).toBe('https://downloads.howdunnit.com/mac/releases.json');
  });

  it('is the one named at build time: https anywhere, http for 127.0.0.1 only', () => {
    expect(updatesUrlFor('store', 'https://updates.example.test/mac/releases.json')).toBe(
      'https://updates.example.test/mac/releases.json',
    );
    expect(updatesUrlFor('store', 'http://127.0.0.1:47824/releases.json')).toBe('http://127.0.0.1:47824/releases.json');
  });

  it('stops the build on any other value rather than falling back to the fixed address', () => {
    for (const bad of [
      'not a url',
      'file:///releases.json',
      'http://updates.example.test/releases.json',
      'http://localhost:47824/releases.json',
      'https://user:pass@updates.example.test/releases.json',
      'https://updates.example.test/releases.json?v=1',
      'https://updates.example.test/releases.json#a',
    ])
      expect(() => updatesUrlFor('store', bad), bad).toThrow(/HOWDUNNIT_UPDATES_URL/);
  });

  it('is none for the free build, whatever is named', () => {
    expect(updatesUrlFor('github', undefined)).toBeNull();
    expect(updatesUrlFor('github', 'https://updates.example.test/releases.json')).toBeNull();
  });
});
