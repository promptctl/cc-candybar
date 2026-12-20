// [LAW:types-are-the-program] The stage WebLLM is loading a model in. Each
// stage reports its own progress from 0 to 1, so a reading without its stage
// would show a finished download falling back to 0%.
export type LoadStage =
  | { kind: "download" }
  | { kind: "load" }
  | { kind: "compile" }
  | { kind: "unnamed"; phrase: string };

// [LAW:one-source-of-truth] exception: WebLLM names its stage only in the
// prose of each progress report, starting with one of these phrases, and
// exports none of them, so the page keeps a copy. A test holds each phrase to
// the installed loader's source.
export const PHRASES: readonly (readonly [phrase: string, stage: LoadStage])[] = [
  ["Start to fetch params", { kind: "load" }],
  ["Fetching param cache", { kind: "download" }],
  ["Loading model from cache", { kind: "load" }],
  ["Loading GPU shader modules", { kind: "compile" }],
  ["Finish loading on", { kind: "load" }],
];

// [LAW:parse-dont-validate] A report's text is read once, where it enters. A
// phrase not listed is a stage of its own, under the loader's own words up to
// its first count, so every report of that stage carries one phrase.
export function stageOf(text: string): LoadStage {
  const known = PHRASES.find(([phrase]) => text.startsWith(phrase));
  return known ? known[1] : { kind: "unnamed", phrase: text.split(/[[:\d]/)[0]!.trim() };
}

const NAMES = { download: "Downloading", load: "Loading", compile: "Compiling shaders" };

export const stageName = (stage: LoadStage) => (stage.kind === "unnamed" ? stage.phrase : NAMES[stage.kind]);
