import { roundMs, spanMs, type Timekeeper } from "../../time.js";
import type { Field } from "../../utils/logfmt.js";

// [LAW:nothing-unseen] Where a turn's time went. A slot passes these stages in
// order: the renderer's turn, the hop to it, the host's landing of its output
// (its stored writes, the config files it wrote, discovery of what moved) and
// every turn that landing waited on, each under the prefix of why it ran.
export const STAGES = ["turn", "hop", "land", "stored", "discovery"] as const;
export const STAGE_PREFIXES = ["subscribed", "config", "done"] as const;
export type Stage = (typeof STAGES)[number];
export type StagePrefix = (typeof STAGE_PREFIXES)[number];

// A stage run and its time in ms, `null` for one whose clock could not be read.
export type Stages = ReadonlyArray<readonly [name: string, ms: number | null]>;

// The recorder of one slot's stages. Every turn the slot runs writes into it,
// nested ones through `under`, so their stages carry the name of why they ran.
// [LAW:types-are-the-program] A stage is a synchronous run: one that returned a
// promise would be timed to its start and read as finished.
type Synchronous<T> = T extends PromiseLike<unknown> ? never : T;
export interface Stager {
  time<T>(stage: Stage, run: () => Synchronous<T>): T;
  add(stage: Stage, ms: number | null): void;
  under(prefix: StagePrefix): Stager;
}

// [LAW:no-silent-failure] `taken` reports a clock that cannot be read as the
// daemon's, and the stage reads unknown: timing never aborts the work timed.
export function stagerOver(
  clock: Pick<Timekeeper, "monotonic">,
  taken: <Value>(what: string, operation: () => Value) => Value | null,
): { readonly stager: Stager; readonly stages: () => Stages } {
  const spans: Array<[string, number | null]> = [];
  const scoped = (prefix: string): Stager => {
    const named = (stage: Stage): string =>
      prefix === "" ? stage : `${prefix}.${stage}`;
    const add = (stage: Stage, ms: number | null): void => {
      spans.push([named(stage), ms]);
    };
    return {
      add,
      time: (stage, run) => {
        const since = taken("stage clock", () => clock.monotonic());
        try {
          return run();
        } finally {
          add(
            stage,
            since === null
              ? null
              : taken("stage clock", () =>
                  // Sub-millisecond, since most stages are too short for a
                  // whole one; the field rounds the total once.
                  spanMs(since, clock.monotonic(), 3),
                ),
          );
        }
      },
      under: (nested) => scoped(prefix === "" ? nested : `${prefix}.${nested}`),
    };
  };
  return { stager: scoped(""), stages: () => [...spans] };
}

// The recorder of a slot nothing reads the stages of: it times nothing, and
// its stages are none. A slot that carries stages builds the other.
const none: Stager = {
  time: (_stage, run) => run(),
  add: () => {},
  under: () => none,
};
export const UNTIMED = { stager: none, stages: (): Stages => [] };

// [LAW:single-enforcer] Stages as the fields of an event, in the order each
// stage first ran. A stage that ran more than once (a click's changes each
// settle) is one field, its times added to a tenth of a millisecond, with a
// `.runs` field saying how many; a stage with a time that could not be read
// is `-`: it ran, and its clock could not be read.
export function stageFields(stages: Stages): Field[] {
  const total = new Map<string, { ms: number | null; runs: number }>();
  for (const [stage, ms] of stages) {
    const seen = total.get(stage);
    total.set(stage, {
      ms:
        seen === undefined
          ? ms
          : seen.ms === null || ms === null
            ? null
            : seen.ms + ms,
      runs: (seen?.runs ?? 0) + 1,
    });
  }
  return [...total].flatMap(([stage, { ms, runs }]): Field[] => [
    [stage, ms === null ? "-" : `${roundMs(ms, 1)}ms`],
    ...(runs > 1 ? ([[`${stage}.runs`, String(runs)]] as Field[]) : []),
  ]);
}

// Whether a field of an event is a stage's time: a stage's name, under the
// prefix of every turn it was nested in.
const STAGE_FIELD = new RegExp(
  `^((${STAGE_PREFIXES.join("|")})\\.)*(${STAGES.join("|")})$`,
);
export const isStageField = (name: string): boolean => STAGE_FIELD.test(name);
