import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { checkPackage } from '../../scripts/check-package.mjs';
import { tempDir } from '../helpers/temp';

/** An unpacked app with everything in it that should be. */
function goodApp(): string {
  const dir = tempDir('check-package-');
  const runtime = join(
    dir,
    'resources',
    'app.asar.unpacked',
    'node_modules',
    'onnxruntime-node',
    'bin',
    'napi-v6',
    'win32',
    'x64',
  );
  mkdirSync(runtime, { recursive: true });
  for (const f of ['onnxruntime.dll', 'onnxruntime_binding.node']) writeFileSync(join(runtime, f), 'x');
  mkdirSync(join(dir, 'resources', 'models', 'model'), { recursive: true });
  writeFileSync(join(dir, 'resources', 'models', 'model', 'model.onnx'), 'x');
  writeFileSync(join(dir, 'resources', 'LICENSE.txt'), 'MIT');
  return dir;
}
const runtimeOf = (dir: string): string =>
  join(dir, 'resources', 'app.asar.unpacked', 'node_modules', 'onnxruntime-node', 'bin', 'napi-v6', 'win32', 'x64');

describe('checkPackage', () => {
  it('accepts an app with the model, the licence and the runtime', () => {
    expect(checkPackage(goodApp())).toEqual([]);
  });

  it('names a missing model folder, licence and runtime', () => {
    const dir = tempDir('check-package-empty-');
    mkdirSync(join(dir, 'resources'), { recursive: true });
    const problems = checkPackage(dir);
    expect(problems).toHaveLength(4);
    expect(problems.join('\n')).toMatch(/models/);
    expect(problems.join('\n')).toMatch(/LICENSE\.txt/);
    expect(problems.join('\n')).toMatch(/onnxruntime\.dll/);
    expect(problems.join('\n')).toMatch(/onnxruntime_binding\.node/);
  });

  it('refuses the DirectML files, which are not open source', () => {
    const dir = goodApp();
    for (const f of ['DirectML.dll', 'dxcompiler.dll', 'dxil.dll']) writeFileSync(join(runtimeOf(dir), f), 'x');
    const problems = checkPackage(dir);
    expect(problems).toHaveLength(3);
    for (const f of ['DirectML.dll', 'dxcompiler.dll', 'dxil.dll']) expect(problems.join('\n')).toContain(f);
  });

  it('refuses a runtime folder for another platform', () => {
    const dir = goodApp();
    const bin = join(runtimeOf(dir), '..', '..');
    mkdirSync(join(bin, 'darwin', 'arm64'), { recursive: true });
    mkdirSync(join(bin, 'linux', 'x64'), { recursive: true });
    const problems = checkPackage(dir);
    expect(problems.some((p) => /darwin/.test(p))).toBe(true);
    expect(problems.some((p) => /linux/.test(p))).toBe(true);
  });
});
