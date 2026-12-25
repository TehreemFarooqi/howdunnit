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

## Measured with version 0.4.0

| What was measured | Sample | Result |
|---|---|---|
| Hearing a question | 8 public OpenTelemetry community meetings not used to write the rules, questions labelled before the run, run once | 113 of 122 questions picked up (92.6 percent); also fired on 365 of 927 other turns (39 percent) |
| Provider compatibility | 4 providers | Project notes were prepared on Anthropic, OpenAI and a Gemini-compatible endpoint; tool calling and answers ran on native Gemini. Each default model accepted its reasoning setting. |
| Meeting capture | One Windows 11 PC | PC-audio capture works under the sandbox, with every video track removed and a live audio level |

## Limits of these figures

The meeting questions are the hard case. In those meetings only about 8 percent of the questions asked could be answered from the repository at all (an estimate).

The question detector is set to miss few questions, so it also fires on many turns that are not questions. An automatic answer that finds nothing in the project is not shown.

Seven questions in one staged meeting are not a benchmark of the time to answer.

The question sets for the two private projects are not published, because they are written from the code and history of those projects and would give them away. Those results cannot be rerun from this repository.

A command for grading answers to your own questions is on the [roadmap](roadmap.md). Until then, to try it by hand, start with the [Billing Sample walkthrough](getting-started.md#try-the-sample-project-first). When reporting results, include the release or commit, provider and model, question set, how you checked the answers, and what failed.
