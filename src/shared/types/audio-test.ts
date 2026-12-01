// The check of the microphone and the PC audio before a meeting.

/** Why main ended an audio test by itself. Pages read the code, never a sentence. */
export type AudioTestEndReason = 'timeout' | 'meeting' | 'navigation' | 'crashed' | 'closed';

/** A level of 0 to 3 for a source that is open, null for one that is not. */
export type AudioLevel = 0 | 1 | 2 | 3 | null;

/** What the audio test's hidden window reports to main. */
export interface AudioTestReport {
  mic: AudioLevel;
  pc: AudioLevel;
  micError: boolean;
  pcError: boolean;
  /** The microphone chosen could not be opened and the default one is open instead. */
  micFellBack?: boolean;
}

/** Pushed to the main window while a test runs, and once when it ends by itself. `testId` names the test the message belongs to. */
export type AudioTestStatus =
  | ({ running: true; testId: number } & AudioTestReport)
  | { running: false; testId: number; reason: AudioTestEndReason };

/** The reply of the audio-test channel. `endsAt` is on the clock of main (milliseconds since 1970). A refusal carries a code and a sentence. */
export type AudioTestReply =
  | { granted: true; testId: number; endsAt: number }
  | { granted: false; reason: 'meeting' | 'window' | 'failed'; message: string };
