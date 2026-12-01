// Asks for a flow, process or walkthrough (not a lookup such as "how is the cache keyed"). Word patterns only, so spoken questions without "?" work too.
export const STEPS =
  /\bhow (does|do|did)\b[^?.!]*\b(work|works|happen|happens|run|runs|flow|flows|get|gets)\b|\bwalk (me )?through\b|\bwhat happens\b|\bsteps?\b|\bflow\b|\bsequence\b|\bprocess\b|\bpipeline\b|\bexplain how\b/i;
