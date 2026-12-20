// What the app says when an account has no plan. Plans, prices and payment live on the website; the app opens its pages (see web-pages.ts).

/** What a prepare answers: it started, or the account has no plan yet and the person has to choose one first. */
export type PrepareOutcome = { ok: true } | { ok: false; reason: 'plan-needed' };

/**
 * What a prepare, a build or a catch-up is refused with while the account has no plan and no plan step is on the screen to take over.
 * Names the one place that has the control: Settings, in the Howdunnit account group.
 */
export const PLAN_NEEDED_SENTENCE = 'This account has no plan yet. Open Settings and press Choose a plan.';
