export type SetupStep = 1 | 2;

interface AdvanceState {
  /** The last connection test of this step's provider passed. */
  verifyOk: boolean;
  /** A non-empty model is stored in the settings (a provider's default counts). Typing one and clearing it again leaves this false. */
  modelStored: boolean;
}

/**
 * Whether the step's button (Next, then Finish) is enabled. Step 1 cannot be skipped: it needs a good test of the
 * answers provider and a stored model. Step 2's Finish needs a good test of the transcription key; without a key, "Skip for now" finishes
 * instead (`canSkip`).
 */
export function canAdvance(step: SetupStep, s: AdvanceState): boolean {
  if (step === 2) return s.verifyOk;
  return s.verifyOk && s.modelStored;
}

/**
 * Whether "Skip for now" is offered and enabled: on the transcription step, always. It finishes setup with no transcription key; a key
 * that was typed and not tested is not stored by it (the text in the field is only saved by the field's own Save button).
 */
export function canSkip(step: SetupStep): boolean {
  return step === 2;
}

/** Why Next is disabled on step 1, or null when it is enabled. */
export function nextHint(s: AdvanceState): string | null {
  if (canAdvance(1, s)) return null;
  return s.verifyOk ? 'Choose a model for this provider to continue.' : 'Test the connection to continue.';
}

/** Why Finish is disabled on step 2, or null when it is enabled. */
export function finishHint(s: AdvanceState): string | null {
  return canAdvance(2, s) ? null : 'Test the connection to finish.';
}

/** The step the Back button returns to. */
export function previousStep(step: SetupStep): SetupStep {
  return step === 2 ? 1 : step;
}
