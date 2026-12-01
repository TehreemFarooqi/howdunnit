import type { LANGUAGES } from '../../../../../src/main/brain/index/lang/registry';

// @ts-expect-error a grammar without its definition must not compile
export const missing: typeof LANGUAGES = { typescript: { spec: {} as never } };
