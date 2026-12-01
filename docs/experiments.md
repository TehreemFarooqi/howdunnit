# Evaluation

What has been measured so far, each with its sample size. Answers were graded by a model judge that asks whether the question that was asked got answered and whether what the answer says is accurate. Its grades were checked by hand.

| What was measured | Sample | Result |
|---|---|---|
| Typed questions, answered from project notes only | 61 questions about two private projects, written from each project's own history | 48 correct and 11 partly correct (59 of 61 correct or in part), 2 misleading, 0 not answered |
| Questions from real meetings | 12 questions from recordings of public OpenTelemetry community meetings, asked of project notes built from the public repositories | 6 answered, 3 partly answered, 2 misleading, 1 not answered |
| Hearing a question | 8 public OpenTelemetry community meetings not used to write the rules, questions labelled before the run, run once | 113 of 122 questions picked up (92.6 percent); also fired on 365 of 927 other turns (39 percent) |
| Time to prepare | Two private projects (12 and 21 pages); the Billing Sample (5 pages) | 14 and 16 minutes; about two and a half minutes |
| Time to answer | Three recorded demos | Between 3 and 4 seconds to the first words |
| Provider compatibility | 4 providers | Project notes were prepared on Anthropic, OpenAI and a Gemini-compatible endpoint; tool calling and answers ran on native Gemini. Each default model accepted its reasoning setting. |
| Question lookup | 130 questions | Exact matching and the code graph did not meet their bar, so the lookup does not use them |
| Meeting capture | One Windows 11 PC | PC-audio capture works under the sandbox, with every video track removed and a live audio level |

The meeting questions are the hard case. In those meetings only about 8 percent of the questions asked could be answered from the repository at all (an estimate).

The question detector is set to miss few questions, so it also fires on many turns that are not questions. An automatic answer that finds nothing in the project is not shown.

The time to answer comes from three recorded demos and is not a benchmark.

The question sets for the two private projects are not published, because they are written from the code and history of those projects and would give them away. Those results cannot be rerun from this repository.

A command for grading answers to your own questions is on the [roadmap](roadmap.md). Until then, to try it by hand, start with the [Billing Sample walkthrough](getting-started.md#try-the-sample-project-first). When reporting results, include the release or commit, provider and model, question set, how you checked the answers, and what failed.
