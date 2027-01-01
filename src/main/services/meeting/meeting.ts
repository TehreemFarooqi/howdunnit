import type { AccountRun } from '../account/run-log';
import { UserFacingError } from '../../ipc/user-facing-error';
import {
  MIC_UNAVAILABLE_NOTICE,
  PC_UNAVAILABLE_NOTICE,
  isAudioFrame,
  type AudioSourceTag,
  type SourceName,
} from '../../../shared/audio';
import { listenSentence, type ListenReason } from '../../../shared/account-reasons';
import { knownResetsAt } from '../account/reset-day';
import { isMeetingRunning } from '../../../shared/meeting-state';
import type { MeetingStatus, MeetingTranscript, Speaker, SttTurn } from '../../../shared/types';
import { isEcho } from '../../brain/meeting/echo';
import type { ActiveTopic, Gaps } from '../../brain/meeting/context';
import { noKeyMessage } from '../../../shared/stt-providers';
import { MSG_NOT_STARTED, MSG_SPEECH_DISCONNECTED, type MeetingAgreement } from './meeting-agreement';
import type { EarlyAnswer } from './early-answer';
import { AudioSources } from './meeting-audio';
import { MeetingRun, noCounts, runDeps } from './meeting-run';
import { MSG_PAUSED_TOO_LONG, MSG_SLEPT, SilenceWatch } from './meeting-silence';
import { attempt, attemptValue, closeQuietly } from './meeting-steps';
import {
  ANSWER_KEY_CALL_MS,
  AUTO_QUESTION_TTL_MS,
  HOTKEY_WINDOW_MS,
  RECENT_TURNS_SHOWN,
  type ASK_REPLACED,
  type AnswerReport,
  type AskHandle,
  type MeetingDeps,
  type StartResult,
} from './meeting-types';
import type { SttProvider } from '../stt/provider';

export * from './meeting-types';
export { normalisedWords } from './meeting-questions';

// Who owns "a meeting is on": this class, in the main process. It alone opens the speech session, and it alone says
// whether audio frames and the display-capture grant are allowed. Every way a meeting can end (Stop, a refusal, the
// socket closing, the overlay going away, quitting) runs through teardown(), which drops the meeting's run (its transcript
// and everything else it held), closes the sessions and makes the overlay focusable again. Nothing here touches the disk,
// and nothing logs speech or keys.

const MSG_STOPPED = 'The meeting was stopped before it started.';
/** The sentence for a speech service that cannot be reached, naming the provider in use. */
export function openFailedMessage(sttName: string): string {
  return `Could not reach the speech service. Check your ${sttName} key and connection.`;
}

export class MeetingService {
  private state: MeetingStatus['state'] = 'idle';
  private message: string | undefined;
  private generation = 0;
  /** The meeting whose socket closed while it was still starting. */
  private closedGen = -1;
  /** The meeting that is starting or listening; null when none is. All it held goes with it at the end, so the next meeting starts with nothing. */
  private run: MeetingRun | null = null;

  constructor(private readonly deps: MeetingDeps) {}

  /**
   * `microphone` is the live value, only while a meeting is on: what this meeting asked for while it is starting, then
   * whether the microphone session is open. It is not the setting, which can change mid-meeting.
   */
  status(): MeetingStatus {
    const s: MeetingStatus = { state: this.state };
    if (this.message !== undefined) s.message = this.message;
    const run = this.run;
    if (!run) return s;
    if (isMeetingRunning(this.state)) {
      Object.assign(s, run.audio.facts(this.state === 'starting'));
      // The run's id is the generation its start took, which changes only when a meeting begins or ends: it names this meeting for as long as it is starting or listening.
      s.meetingId = run.id;
      s.projectId = run.project;
      s.autoAnswer = this.deps.autoAnswer?.() === true; // the live setting: a switch that takes effect at once
      const notices = run.answerNotices();
      if (notices.length > 0) s.answerNotices = notices;
    }
    return s;
  }

  /** The project this meeting answers about while it is starting or listening; null otherwise. Never the live active project. */
  projectId(): string | null {
    return this.run?.project ?? null;
  }

  async start(senderId: number): Promise<StartResult> {
    if (senderId !== this.deps.overlayId())
      return { ok: false, message: 'Meetings can only be started from the overlay.' };
    if (isMeetingRunning(this.state)) return { ok: false, message: 'A meeting is already running.' };

    // The note is used once: a start takes it whether or not it goes on to open anything, so a second start finds none.
    const note = attemptValue(() => this.deps.takeAgreement(), null);
    const id = ++this.generation;
    // Every failure from here ends the meeting through teardown, which closes the bar and gives the main window the reason.
    // A meeting answers about the active project, so it starts only for the project the words named.
    if (!note || attemptValue(() => this.deps.activeProject(), null) !== note.projectId) {
      this.teardown('error', MSG_NOT_STARTED);
      return { ok: false, message: MSG_NOT_STARTED };
    }
    // From here the meeting keeps the note's project, microphone, automatic answers and answer destination for its whole life: the settings may
    // change from now on and this meeting does not follow them.
    let account: AccountRun | null;
    try {
      account = this.deps.startRun?.(note.projectId) ?? null;
    } catch (err) {
      const message = err instanceof UserFacingError ? err.message : MSG_NOT_STARTED;
      this.teardown('error', message);
      return { ok: false, message };
    }
    const run = this.makeRun(id, senderId, note, account);
    this.run = run;
    if (!this.deps.hasKey()) {
      const message = noKeyMessage(run.speechName);
      this.teardown('error', message);
      return { ok: false, message };
    }
    this.state = 'starting';
    this.message = undefined;
    try {
      this.deps.setMeetingActive(true);
      this.deps.emitState(this.status());
    } catch {
      this.teardown('error', run.openFailed);
      return { ok: false, message: run.openFailed };
    }

    let provider: SttProvider;
    try {
      provider = run.account ? this.deps.sttProvider(run.account.tag.id) : this.deps.sttProvider();
    } catch {
      this.teardown('error', run.openFailed);
      return { ok: false, message: run.openFailed };
    }
    const { pc: session, mic: micSession, refused } = await run.audio.openAtStart(provider);
    if (!session || refused || run !== this.run) {
      if (session) closeQuietly(session); // stopped while connecting: nothing may stay open
      if (micSession) closeQuietly(micSession);
      if (run !== this.run) return { ok: false, message: this.endedMessage(run.id) };
      if (!refused) {
        this.teardown('error', run.openFailed);
        return { ok: false, message: run.openFailed };
      }
      return { ok: false, message: this.endRefused(run, refused) };
    }
    if (this.deps.overlayId() !== senderId) {
      this.teardown('error', MSG_NOT_STARTED); // the main window is told, like any other end with a reason
      // After the meeting is dropped: a stream that reports its own close as it is closed finds the meeting already over.
      closeQuietly(session);
      if (micSession) closeQuietly(micSession);
      return { ok: false, message: 'The overlay window changed. Start again.' };
    }
    run.audio.keep(session, micSession);
    run.destinationHeld = true;
    this.state = 'listening';
    run.silence = this.watchSilence(run);
    attempt('warm-topics', () => this.deps.warmTopics?.(run.project));
    this.warmCache(run);
    attempt('on-listening', () => this.deps.onListening?.());
    try {
      this.deps.setPassive(true);
      this.deps.emitState(this.status());
      if (run.audio.noticeCodes().length > 0) this.emitTranscript(run);
      return { ok: true, source: this.deps.captureSource(), microphone: micSession !== null, meetingId: run.id };
    } catch {
      this.teardown('error', run.openFailed); // closes the session and revokes everything
      return { ok: false, message: run.openFailed };
    }
  }

  /** The run of a meeting that has just taken its note. Its topic updates that arrive without new speech are shown only while it is the meeting listening. */
  private makeRun(id: number, owner: number, note: MeetingAgreement, account: AccountRun | null): MeetingRun {
    const speechName = this.deps.sttName();
    const counts = noCounts();
    const run: MeetingRun = new MeetingRun({
      id,
      owner,
      note,
      audio: new AudioSources(
        {
          current: () => run === this.run,
          listening: () => this.listening(run),
          heard: (t, speaker) => this.onTurn(run, t, speaker),
          cut: (speaker) => {
            run.tail.finishOpen(speaker, this.deps.now());
            if (speaker === 'others') run.questions.cancelEarly(); // a turn that was cut short is never confirmed
          },
          changed: () => this.emitFacts(run),
          disconnected: () => {
            this.closedGen = run.id;
            this.teardown('error', MSG_SPEECH_DISCONNECTED);
          },
          slept: () => this.teardown('error', MSG_SLEPT),
          refused: (reason) => {
            this.endRefused(run, reason);
          },
          keyRefused: () => this.teardown('error', `${speechName} refused the key. Check it in Settings.`),
        },
        note.microphone,
      ),
      // Read once, here: the failure sentences of this meeting name this provider even if a later lookup would fail.
      speechName,
      openFailed: this.deps.openFailedMessage?.() ?? openFailedMessage(speechName),
      topicSearch: (text, projectId) => this.deps.topicSearch?.(text, projectId) ?? [],
      onTopicsMoved: () => {
        if (this.listening(run)) attempt('show-topics', () => this.emitTranscript(run));
      },
      onProblem: () => attempt('emit-state', () => this.deps.emitState(this.status())),
      listening: () => this.listening(run),
      account,
      counts,
      deps: runDeps(this.deps, account, counts),
    });
    return run;
  }

  /**
   * Ends a meeting the account server will not listen for, with the sentence for its code. One that a newer meeting took over did not
   * fail: its run is done.
   */
  private endRefused(run: MeetingRun, reason: ListenReason): string {
    run.account?.refused(`account:${reason}`);
    const message = listenSentence(reason, knownResetsAt());
    this.teardown('error', message, reason === 'meeting_elsewhere' ? 'done' : 'failed');
    return message;
  }

  /** Pauses a meeting nothing is heard in, and ends one that stays paused. */
  private watchSilence(run: MeetingRun): SilenceWatch {
    return new SilenceWatch(
      {
        listeningTo: () => run.audio.listeningTo(),
        answering: () => this.deps.answering?.() === true,
        pause: (minutes) => run.audio.pause(minutes),
        slept: () => this.teardown('error', MSG_SLEPT),
        pausedTooLong: () => this.teardown('error', MSG_PAUSED_TOO_LONG, 'done'),
      },
      this.deps.silenceLimits,
    );
  }

  /** The run is the current meeting and it is listening: what any late reply, turn or open result must find before it changes anything. */
  private listening(run: MeetingRun): boolean {
    return run === this.run && this.state === 'listening';
  }

  /**
   * Loads the provider's prompt cache, once, now that the agreement is taken and the meeting is listening. Only while the destination is still the
   * one the agreement named: the project notes do not go anywhere the user did not agree to. Never throws; a failure is silent.
   */
  private warmCache(run: MeetingRun): void {
    if (!this.deps.warmCache) return;
    // A destination that cannot be read is not the one the agreement named: the project's pages go nowhere then.
    const now = attemptValue<string | null>(() => this.deps.answerDestination(), null);
    if (now === null || now !== run.agreedDestination) return;
    const mine = new AbortController();
    run.warmAbort = mine;
    attempt('warm-cache', () => {
      const warmed = run.account
        ? this.deps.warmCache?.(run.project, mine.signal, run.account)
        : this.deps.warmCache?.(run.project, mine.signal);
      void Promise.resolve(warmed).catch(() => undefined);
    });
  }

  /** Ends a meeting that is starting or listening. An idle or error state is already an ended meeting: nothing more to end. */
  stop(): void {
    if (!isMeetingRunning(this.state)) return;
    this.teardown('idle');
  }

  /**
   * The bar's page could not capture the PC's audio. The meeting goes on: the PC audio is marked unavailable, its speech stream is closed
   * (nothing is sent or billed for a source that is not heard) and the bar is told. Pressing the PC audio on again opens the stream and the page tries again.
   */
  captureFailed(senderId: number): void {
    const run = this.run;
    if (!run || !isMeetingRunning(this.state)) return;
    if (!this.fromOverlay(senderId)) return; // only the bar of this meeting can say its capture failed
    run.audio.captureFailed();
  }

  /**
   * The bar switches the PC audio or the microphone off or on for this meeting. Only the bar of a listening meeting can; the microphone can
   * be switched on although it was off at the start. Off closes that source's speech stream on purpose and drops its frames;
   * on opens a stream again (and clears "unavailable", so a source that failed gets another try). Returns whether anything was accepted.
   */
  setSource(senderId: number, source: SourceName, on: boolean): boolean {
    const run = this.run;
    if (!run || this.state !== 'listening' || !this.fromOverlay(senderId)) return false;
    if (on) {
      run.silence?.askSlept(); // a computer that slept is asked about first
      if (run !== this.run) return false;
      run.silence?.resume();
    } else run.silence?.activity();
    return run.audio.setOn(source, on);
  }

  /** A question typed on this meeting's bar: the person is there. */
  typedQuestion(senderId: number): void {
    if (this.fromOverlay(senderId)) this.run?.silence?.activity();
  }

  /**
   * One PCM frame from a window. Refused unless a meeting is listening and the frame came from the overlay.
   * PC frames go to the first session, microphone frames to the second. A frame of a source that is off or unavailable is accepted and dropped here.
   */
  acceptAudio(senderId: number, frame: unknown, source: AudioSourceTag): boolean {
    if (!isAudioFrame(frame)) return false;
    const run = this.run;
    if (!run || this.state !== 'listening' || !this.fromOverlay(senderId)) return false;
    return run.audio.send(frame, source);
  }

  /** The display-capture grant: the overlay only, only while listening. */
  isCaptureAllowed(webContentsId: number | null): boolean {
    return this.state === 'listening' && webContentsId !== null && this.fromOverlay(webContentsId);
  }

  /**
   * Called right before an automatic answer is handed to the runner: the destination must still be the one the agreement
   * named. If not, auto-answer is paused for the rest of the meeting (the overlay is told once). Manual Asks do not call it.
   */
  autoDestinationHolds(): boolean {
    return this.run?.autoHolds() ?? false;
  }

  askInput(): { query: string; heard: string[] } | null {
    const run = this.run;
    if (!run) return null;
    run.silence?.activity(); // a press of Answer
    run.questions.dropHeld(); // a manual Ask always wins over an automatic one that has not been taken (and over the answer started for it)
    run.questions.abortCall(); // ... and over one that is still being written out
    return this.state === 'listening' ? run.tail.forAsk(this.deps.windowChars()) : null;
  }

  /** The detected question for an automatic answer: that turn is the query, the tail is what the model hears. Once only. */
  takeAutoInput(): { query: string; heard: string[]; early?: EarlyAnswer } | null {
    const run = this.run;
    if (!run) return null;
    const pending = run.questions.takeHeld();
    if (!pending) return null;
    // Automatic answers are a live switch: one switched off while a question waits is off for that question too.
    if (
      !this.deps.autoAnswer?.() ||
      !run.autoHolds() ||
      this.state !== 'listening' ||
      this.deps.now() - pending.at >= AUTO_QUESTION_TTL_MS
    ) {
      pending.early?.cancel(); // a question not handed out takes its held answer with it
      return null;
    }
    return { query: pending.query, heard: pending.heard, ...(pending.early ? { early: pending.early } : {}) };
  }

  /** The notes the conversation is about right now (ids for the answer lookup, titles for the overlay). */
  activeTopic(): ActiveTopic {
    return this.run?.topic.activeTopic() ?? { ids: [], titles: [] };
  }

  /** Resolves when no topic update is waiting (at once when none is). */
  topicSettled(): Promise<void> {
    return this.run?.topic.settled() ?? Promise.resolve();
  }

  /**
   * A meeting answer finished (not one cancelled or failed). Counts it, and counts a gap when the lookup's coverage was
   * thin or none or, failing that, the answer was NOT_FOUND.
   */
  noteAnswer(a: AnswerReport): void {
    const run = this.run;
    if (!run || this.state !== 'listening') return;
    try {
      run.topic.recordAnswer();
      if (a.coverage === 'thin' || a.coverage === 'none')
        run.topic.recordGap({ topicIds: a.topicIds, reason: a.coverage });
      else if (a.notFound) run.topic.recordGap({ topicIds: a.topicIds, reason: 'not-shown' });
    } catch {
      // a missed count is not a broken meeting
    }
  }

  /** Counts only: how many answers and gaps this meeting has had so far. */
  gaps(): Gaps {
    return this.run?.topic.gaps() ?? { total: 0, answers: 0, byTopic: {} };
  }

  /** The account run of the meeting that is starting or listening; null when there is none. */
  accountRun(): AccountRun | null {
    return this.run?.account ?? null;
  }

  /** The Answer key was pressed during this meeting. A press with no meeting is never the start of an Ask's clock. */
  noteHotkey(): void {
    const run = this.run;
    if (!run) return;
    run.hotkeyAt = this.deps.now();
    run.silence?.activity();
  }

  /** Starts the clock for one Ask: at the hotkey press if it was just pressed, else now (or `startedAt`, when the caller waited before this call). */
  beginAsk(trigger: 'manual' | 'auto' = 'manual', startedAt?: number): AskHandle {
    const gen = this.generation; // the meeting that began this ask is the only one that counts its answer
    const now = startedAt ?? this.deps.now();
    const run = this.run;
    const pressed = run?.hotkeyAt ?? null;
    const t0 = trigger === 'manual' && pressed !== null && now - pressed <= HOTKEY_WINDOW_MS ? pressed : now;
    if (run) run.hotkeyAt = null;
    let done = false;
    return {
      firstToken: () => {
        if (done) return;
        done = true;
        const ms = Math.round(this.deps.now() - t0);
        this.deps.recordLatency(ms, trigger);
      },
      noteAnswer: (a) => {
        if (gen !== this.generation) return;
        run?.clearProblems('answer');
        if (run) run.counts[trigger === 'auto' ? 'answersAuto' : 'answersAsked'] += 1;
        this.noteAnswer(a);
      },
      failed: (p) => {
        if (gen === this.generation) run?.noteProblem(p, 'answer');
      },
    };
  }

  /** Why a start that was overtaken ended: the socket closing on us, or a Stop. */
  private endedMessage(id: number): string {
    return this.closedGen === id ? MSG_SPEECH_DISCONNECTED : MSG_STOPPED;
  }

  private fromOverlay(id: number): boolean {
    const run = this.run;
    const overlay = this.deps.overlayId();
    return run !== null && overlay === run.owner && id === run.owner;
  }

  private onTurn(run: MeetingRun, t: SttTurn, speaker: Speaker): void {
    if (!this.listening(run)) return;
    if (t.text.trim() !== '') run.silence?.activity(); // words, of a finished turn or not
    if (speaker === 'you' && run.echoed.has(t.turnIndex)) return;
    const wasFinal =
      t.kind === 'end' && run.tail.turns().some((x) => x.speaker === speaker && x.index === t.turnIndex && x.final);
    run.tail.apply(t, speaker, this.deps.now());
    // A microphone turn is shown while it is open; when it ends and turns out to be the speakers' echo it is removed
    // before the topic tracker or detection see it, and the transcript is emitted again without it.
    if (speaker === 'you' && t.kind === 'end' && !wasFinal && this.dropIfEcho(run, t.turnIndex)) {
      this.emitTranscript(run);
      return;
    }
    // An echo whose microphone turn ended first only shows once the other side's turn is in: look back at the 'you' turns.
    if (speaker === 'others' && t.kind === 'end' && !wasFinal) this.dropEarlierEchoes(run);
    if (t.kind === 'end' && !wasFinal) this.feedContext(run, speaker, t.turnIndex);
    this.emitTranscript(run);
    if (speaker !== 'others') return; // automatic answers look only at what the other side says
    if (t.kind === 'update') run.questions.heard(t.turnIndex);
    else if (t.kind === 'eager') run.questions.eager(t.turnIndex);
    else if (t.kind === 'resumed') run.questions.resumed(t.turnIndex);
    else if (t.kind === 'end' && !wasFinal) run.questions.finalTurn(t.turnIndex);
  }

  private dropEarlierEchoes(run: MeetingRun): boolean {
    const all = run.tail.turns();
    const others = all.filter((x) => x.speaker === 'others');
    let any = false;
    for (const mine of all) {
      if (
        mine.speaker !== 'you' ||
        !mine.final ||
        mine.endedAt === null ||
        !isEcho({ text: mine.text, endedAt: mine.endedAt }, others)
      )
        continue;
      run.tail.remove('you', mine.index);
      run.echoed.add(mine.index);
      any = true;
    }
    return any;
  }

  private dropIfEcho(run: MeetingRun, turnIndex: number): boolean {
    const all = run.tail.turns();
    const mine = all.find((x) => x.speaker === 'you' && x.index === turnIndex);
    if (
      !mine ||
      mine.endedAt === null ||
      !isEcho(
        { text: mine.text, endedAt: mine.endedAt },
        all.filter((x) => x.speaker === 'others'),
      )
    )
      return false;
    run.tail.remove('you', turnIndex);
    run.echoed.add(turnIndex);
    return true;
  }

  private emitTranscript(run: MeetingRun): void {
    const t: MeetingTranscript = {
      turns: run.tail.turns().slice(-RECENT_TURNS_SHOWN),
      topic: run.topic.activeTopic().titles,
    };
    const codes = run.audio.noticeCodes();
    if (codes.length === 0) return this.deps.emitTranscript(t);
    const code = codes[0];
    this.deps.emitTranscript({
      ...t,
      notice: code === 'pc-unavailable' ? PC_UNAVAILABLE_NOTICE : MIC_UNAVAILABLE_NOTICE,
      noticeCode: code,
      noticeCodes: codes,
    });
  }

  private emitFacts(run: MeetingRun): void {
    attempt('emit-state', () => this.deps.emitState(this.status()));
    attempt('emit-transcript', () => this.emitTranscript(run));
  }

  /** A turn has just ended: hand it to the working context. Never throws, never logs. */
  private feedContext(run: MeetingRun, speaker: Speaker, turnIndex: number): void {
    try {
      const turn = run.tail.turns().find((x) => x.speaker === speaker && x.index === turnIndex && x.final);
      if (turn) {
        run.counts.turns += 1;
        run.topic.onFinalTurn(turn.text);
      }
    } catch {
      // a missed topic update is not a broken meeting
    }
  }

  /**
   * An answer is being started for this question (heard questions only, typed ones never come here). The last few are told to the question
   * call, and a repeat of one is not answered by itself. What is returned takes it back, when no answer came.
   */
  noteAsked(query: string): () => void {
    const run = this.run;
    if (!run || this.state !== 'listening') return () => undefined;
    return run.questions.noteAsked(query);
  }

  /**
   * The Answer key: the question call over everything just heard, which may not reply SKIP. Resolves to the question written out, or to
   * null when the call is not available, fails, says SKIP anyway or takes longer than `ms`: the caller then uses the turn as it was heard.
   */
  async writeOutAsk(ms: number = ANSWER_KEY_CALL_MS): Promise<string | null | typeof ASK_REPLACED> {
    const run = this.run;
    if (!run || this.state !== 'listening') return null;
    return run.answerKey.writeOut(ms);
  }

  /** The one way a meeting ends. Dropping the run invalidates every pending step of the meeting that is ending. */
  private teardown(
    next: 'idle' | 'error',
    message?: string,
    outcome: 'done' | 'failed' = next === 'error' ? 'failed' : 'done',
  ): void {
    this.generation++;
    const run = this.run;
    this.run = null; // every late reply, turn and open result of that meeting now finds itself stale
    run?.release();
    // The report of the run is sent and not waited for.
    attempt('report-run', () => run?.account?.end({ outcome, sizes: { ...run.counts } }));
    this.state = next;
    this.message = message;
    // Each step on its own: one that throws must not leave the overlay locked or a stream open.
    run?.audio.closeAll();
    attempt('set-passive', () => this.deps.setPassive(false));
    attempt('set-meeting-active', () => this.deps.setMeetingActive(false));
    attempt('emit-state', () => this.deps.emitState(this.status()));
    attempt('emit-transcript', () => this.deps.emitTranscript({ turns: [], topic: [] }));
    attempt('on-ended', () => this.deps.onEnded());
    // Last: the reason reaches the main window and the bar is closed only after everything above is released.
    attempt('on-end', () => this.deps.onEnd({ message: message ?? null }));
  }
}
