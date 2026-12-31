# Evaluation

Every figure comes with its sample size. Unless a row says otherwise, answers were graded by a model judge. It asks whether the question that was asked got answered and whether what the answer says is accurate, and its grades were checked by hand.

## Version 0.5.0

These results were measured on Claude, the default provider.

| What was measured | Sample | Result |
|---|---|---|
| Questions from meetings and typed ones | 84 questions about six projects: 60 from recordings of public OpenTelemetry meetings, 24 typed about two private projects. Each asked twice; the figures are the average round | Meetings: 44.5 answered, 10.5 partly answered, 4 misleading, 1 not answered. Typed: 23 answered, 1 partly answered |
| How, why and what questions | 47 typed questions about the two private projects, not used to choose this version, each asked twice | 39.5 answered, 6.5 partly answered, 0.5 misleading, 0.5 not answered |
| Questions typed into the installed app | 38 questions about three public projects, each answer checked against the code by an AI assistant, not by the judge | 36 right, one of them with an inexact side remark, and 2 partly right |
| Questions spoken in a live meeting | One staged meeting, 9 lines played through a laptop's speaker, automatic answers on | The 7 questions were answered by themselves and the 2 lines of small talk were left alone. 6 answers were right, one of them with a wrong side remark. The seventh question was worded unclearly, and the answer said what it could not find. Checked against the code by an AI assistant |
| Time to answer a spoken question | The same 7 questions, played in a second staged meeting | 3.6 to 4.6 seconds from the last spoken sound to the first words of the answer, 4.0 in the middle |
| Time to prepare | Projects with 20, 24 and 444 files of code and configuration | 1.9, 1.6 and 9.2 minutes; a second run of the largest took 9.7 |

The version was chosen with the help of the 84 questions, so the 47 are the fairer check of it. The first two rows were measured with the same requests outside the app.

## Automatic answers on the main branch, not yet released

The small model now judges only the new turn. Both versions ran on the same recordings, each through its own question detector.

| What was measured | Version 0.6.0 | Main branch |
|---|---|---|
| Automatic answers started, per hour of meeting | 33.2 | 34.1 |
| Questions about the project that got an automatic answer | 101 of 135 (75 percent) | 108 of 135 (80 percent) |
| Automatic answers that took up an earlier question in place of the new turn | 6 | 0 |
| Automatic answers to turns that asked nothing | 21 of 626 turns | 20 of 626 turns |
| Automatic answers to questions about people or the meeting | 23 of 62 | 21 of 62 |
| Time of the small model's call, one call at a time | 708 ms | 834 ms |
| Answers with a clear remark about themselves, such as "I don't have that part" | 5 of 11 | 2 of 11 |

The sample is 846 turns from recordings of 6 public OpenTelemetry community meetings (4.7 hours) that were not used to write the instructions, run once on Claude Haiku 5.5; nothing was heard live. An AI assistant that did not see the answers labelled the turns, and a second one corrected 12 labels before counting. The difference in project questions could be chance (about one time in five). The second assistant counted the earlier questions, knowing which version wrote them. The time is the middle of 72 turns. The last row is 11 questions about the Billing Sample, each asked once and read without knowing the version.

## Automatic answers in version 0.6.0

| What was measured | Version 0.5.0 | Version 0.6.0 |
|---|---|---|
| Automatic answers started, per hour of meeting | 70.9 | 58.6 |
| Questions about the project that got an automatic answer | 109 of 113 (96 percent) | 107 of 113 (95 percent); 2 more repeated a question from the two minutes before |
| Automatic answers that were for a question about the project | 109 of 352 (31 percent) | 107 of 291 (37 percent) |
| Automatic answers that were for a question of any kind, also social ones | 215 of 352 (61 percent) | 207 of 291 (71 percent) |

The sample is 1,049 turns from recordings of 8 public OpenTelemetry community meetings (5 hours). The small model's replies were stored once and both versions replayed on them, so nothing was heard live, and the replay counts the turns of every speaker. The turns were labelled by an AI assistant that did not see which version answered; a second one labelled 120 of them on its own and agreed on 97 percent about what is a question about the project. The replay does not cover the instruction that lets the small model skip a question already answered, so the 107 of 113 leaves those skips out. A later run on the same meetings that did cover it gave 87 of 113 (77 percent) for version 0.6.0, which is the figure to expect in a meeting.

## Measured with version 0.4.0

| What was measured | Sample | Result |
|---|---|---|
| Hearing a question | 8 public OpenTelemetry community meetings not used to write the rules, questions labelled before the run, run once | 113 of 122 questions picked up (92.6 percent); also fired on 365 of 927 other turns (39 percent) |
| Provider compatibility | 4 providers | Project notes were prepared on Anthropic, OpenAI and a Gemini-compatible endpoint; tool calling and answers ran on native Gemini. Each default model accepted its reasoning setting. |
| Meeting capture | One Windows 11 PC | PC-audio capture works under the sandbox, with every video track removed and a live audio level |

## Limits of these figures

The meeting questions are the hard case. In those meetings only about 8 percent of the questions asked could be answered from the repository at all (an estimate).

The question detector is set to miss few questions, so it can also start on turns that ask nothing: 20 of 626 such turns on the main branch. An automatic answer that finds nothing in the project is not shown.

Seven questions in one staged meeting are not a benchmark of the time to answer.

The question sets for the two private projects are not published, because they are written from the code and history of those projects and would give them away. Those results cannot be rerun from this repository.

A command for grading answers to your own questions is on the [roadmap](roadmap.md). Until then, to try it by hand, start with the [Billing Sample walkthrough](getting-started.md#try-the-sample-project-first). When reporting results, include the release or commit, provider and model, question set, how you checked the answers, and what failed.
