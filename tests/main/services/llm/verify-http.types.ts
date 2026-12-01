import type { verifyByGet } from '../../../../src/main/services/llm/verify-http';

// A key check is given no signal by any caller (`verify` takes none), so the shared GET offers none: an option nobody passes would
// read as cancellation that never happens.
type Options = Parameters<typeof verifyByGet>[0];
export const noSignal: 'signal' extends keyof Options ? never : true = true;
