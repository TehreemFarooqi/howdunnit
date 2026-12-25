/**
 * The one clock ceiling the tests keep: a regex has no work counter, so the guards against catastrophic
 * backtracking (the redaction patterns, the question rules, the plain-words check, the token scan's receiver
 * pattern and the patterns that cut and sort files into pieces) bound the time itself. Only those tests use it. Every other test is bounded by work (calls counted, a line skipped, a wait that ends on
 * abort), never by the clock.
 *
 * The slowest of the guarded inputs took 70 ms on a quiet machine (redact, 30 runs; plain-words at most 4 ms in 6
 * runs and question-rules 2 ms in 42 runs).
 * The ceiling is about 28 times that and stays under Vitest's own 5 s test limit; backtracking takes seconds to minutes and
 * grows with the input.
 */
export const REGEX_BACKTRACK_CEILING_MS = 2_000;
