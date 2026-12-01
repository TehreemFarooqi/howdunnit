// A "why" question is the only kind that reads raw history (conversations, commits, memory notes) at answer time.
// Detected by words alone, so it costs nothing and a model can't be talked into it.
const WHY =
  /\bwhy\b|\bhow come\b|\breason|\brationale|\bdecid|\bdecis|\bchose\b|\bchoose\b|\bchoice\b|\binstead of\b|\btrade-?offs?\b|\balternatives?\b|\boriginally\b|\bdid we (try|consider)\b|\bwhat made us\b/i;

// 'decid*' alone is not a why cue in a present-tense 'how does/is/are ...' question ('how does the check decide whether ...').
const DECIDE = /\bdecid|\bdecis/i;
const PRESENT_HOW = /^\s*how\s+(do|does|is|are)\b/i;

export function isWhyQuestion(question: string): boolean {
  if (!WHY.test(question)) return false;
  if (!PRESENT_HOW.test(question)) return true;
  return WHY.test(question.replace(new RegExp(DECIDE.source, 'gi'), ' '));
}
