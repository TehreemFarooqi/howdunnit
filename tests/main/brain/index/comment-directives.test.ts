import { describe, expect, it } from 'vitest';
import { extractFacts } from '../../../../src/main/brain/index/facts';
import { isToolDirective } from '../../../../src/main/brain/index/comments';
import { blankComments } from '../../../../src/main/brain/understand/comment-free';

// A comment that a build tool, compiler, generator or linter reads is part of the code's behaviour, so the writers keep it.
// An ordinary comment is blanked: it can be out of date.

const shown = async (rel: string, text: string): Promise<string> => {
  const f = await extractFacts(rel, text);
  return blankComments(text.split('\n'), f.comments ?? [])
    .map((l) => l.trimEnd())
    .join('\n');
};

describe('isToolDirective', () => {
  const kept = [
    '//go:build linux',
    '// go:generate stringer -type=Kind',
    '// +kubebuilder:object:root=true',
    '// +genclient',
    '// +k8s:deepcopy-gen=package',
    '// @ts-ignore',
    '/* @ts-expect-error */',
    '// eslint-disable-next-line no-console',
    '/* eslint-env node */',
    '/* prettier-ignore */',
    '/* istanbul ignore next */',
    '/* c8 ignore next */',
    '//nolint:errcheck',
    '# noqa: E501',
    '# type: ignore',
    '# pyright: basic',
    '# mypy: ignore-errors',
    '# pylint: disable=unused-import',
    '// swiftlint:disable force_cast',
    '// #pragma mark - Setup',
    '// pragma once',
    '# -*- coding: utf-8 -*-',
    '#!/usr/bin/env python3',
    '# type: List[int]',
    '# type: Dict[str, int]',
    '# type: (int, str) -> bool',
    '# coding=utf-8',
    '# coding: latin-1',
    '# vim: set ts=4 sw=4:',
    '# fmt: off',
    '# fmt: skip',
    '# isort: skip_file',
    '# flake8: noqa',
    '# rubocop:disable Style/Foo',
    '// biome-ignore lint/suspicious/noExplicitAny: reason',
    '// tslint:disable-next-line',
    '/* @flow */',
    '/// <reference path="a.d.ts" />',
    '// NOLINT',
    '# NOQA',
    '/* eslint no-console: "error" */',
    '/* eslint-disable */',
    '/* istanbul ignore else */',
  ];
  for (const c of kept) it(`keeps ${c}`, () => expect(isToolDirective(c, c.startsWith('#!'))).toBe(true));

  const dropped = [
    '// the type: of the value is checked later',
    '// we use go: to start a goroutine',
    '// +1 for the retry',
    '// 5 + x is the offset',
    '// region helpers',
    '// endregion',
    '# note about noqa in this file',
    '// TODO: later',
    '// +1 to this',
    '// type: see below',
    '// eslint is slow here',
    '// eslint-style rules are discussed elsewhere',
    '// istanbul was the old tool',
    '// c8 is what we use',
    '// fmt: is a prefix here',
    '// coding standards are in the wiki',
    '// <reference> is a word here',
  ];
  for (const c of dropped) it(`blanks ${c}`, () => expect(isToolDirective(c, false)).toBe(false));

  it('reads a shebang only on the first line of the file', () => {
    expect(isToolDirective('#!/bin/sh', false)).toBe(false);
  });
});

describe('how much of a directive span is kept', () => {
  const line = (n: number): string => '// eslint-disable-next-line ' + 'x'.repeat(n);
  it('keeps a one-line directive of at most 200 characters, and blanks a longer one', () => {
    const ok = line(200 - '// eslint-disable-next-line '.length);
    expect(ok.length).toBe(200);
    expect(blankComments([ok], [{ startRow: 0, startCol: 0, endRow: 0, endCol: ok.length }])).toEqual([ok]);
    const long = ok + 'y';
    expect(blankComments([long], [{ startRow: 0, startCol: 0, endRow: 0, endCol: long.length }])).toEqual([
      ' '.repeat(long.length),
    ]);
  });
  it('keeps only the first line of a multi-line span that opens with a directive, and blanks the rest', () => {
    const lines = ['/* eslint-disable', ' * because the old text', ' */', 'code();'];
    const r = { startRow: 0, startCol: 0, endRow: 2, endCol: 3 };
    expect(blankComments(lines, [r])).toEqual(['/* eslint-disable', ' '.repeat(23), '   ', 'code();']);
  });
  it('blanks a multi-line span whose first line is not a directive, even when a later line looks like one', () => {
    const lines = ['/* the notes', ' * eslint-disable here', ' */'];
    const r = { startRow: 0, startCol: 0, endRow: 2, endCol: 3 };
    expect(blankComments(lines, [r]).map((l) => l.trim())).toEqual(['', '', '']);
  });
  it('blanks a multi-line span whose directive first line is over 200 characters', () => {
    const first = line(200);
    expect(
      blankComments([first, '// more'], [{ startRow: 0, startCol: 0, endRow: 1, endCol: 7 }]).map((l) => l.trim()),
    ).toEqual(['', '']);
  });
});

describe('what a writer is shown of a file with directives', () => {
  it('keeps a Go build tag and blanks an ordinary comment', async () => {
    const out = await shown('a.go', '//go:build linux\npackage a\n// ordinary note\nvar x = 1\n');
    expect(out).toBe('//go:build linux\npackage a\n\nvar x = 1\n');
  });
  it('keeps a code-generation marker and a generator directive in Go', async () => {
    const out = await shown('a.go', '// +kubebuilder:object:root=true\ntype T struct{}\n// go:generate stringer\n');
    expect(out).toBe('// +kubebuilder:object:root=true\ntype T struct{}\n// go:generate stringer\n');
  });
  it('keeps a TypeScript directive, blanks the other comment on the same file', async () => {
    const out = await shown('a.ts', '// @ts-ignore\nconst a: number = "x"; // the type: here is odd\n');
    expect(out).toBe('// @ts-ignore\nconst a: number = "x";\n');
  });
  it('keeps Python directives and the shebang, blanks an ordinary comment', async () => {
    const out = await shown(
      'a.py',
      '#!/usr/bin/env python3\n# -*- coding: utf-8 -*-\nx = 1  # noqa\ny = 2  # plain words\n',
    );
    expect(out).toBe('#!/usr/bin/env python3\n# -*- coding: utf-8 -*-\nx = 1  # noqa\ny = 2\n');
  });
  it('keeps a Swift lint directive and blanks an ordinary comment', async () => {
    const out = await shown('a.swift', '// swiftlint:disable force_cast\nlet a = 1 // plain words\n');
    expect(out).toBe('// swiftlint:disable force_cast\nlet a = 1\n');
  });
});
