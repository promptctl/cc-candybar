import type { Act } from "../../renderer-interface/interface.js";
import { parseEvaluatedRun } from "../../click/wire.js";
import type { Asked } from "../../utils/outcome.js";

export type RequestedRun = Extract<Act, { kind: "run" }>;

// [LAW:types-are-the-program] A launch takes decoded arguments.
export type RunAct = Omit<RequestedRun, "evaluated"> & {
  readonly program: string;
  readonly args: readonly string[];
  readonly env: Readonly<Record<string, string>>;
};

// [LAW:parse-dont-validate] A run act as the launch edge takes it: the draw's
// evaluation its renderer checked it drew (src/renderer/verbs/index.ts), as a
// program, its arguments and its environment, or why it cannot be launched.
export function decodeRun(pending: RequestedRun): Asked<RunAct> {
  const { evaluated, ...request } = pending;
  const { action } = request;
  const read = parseEvaluatedRun(evaluated);
  if (read.kind === "failed")
    return { kind: "failed", reason: `run ${action}: ${read.reason}` };
  const {
    run: [program, ...args],
    env,
  } = read.value;
  return program === undefined || program === ""
    ? {
        kind: "failed",
        reason: `run ${action}: the program evaluated to nothing`,
      }
    : { kind: "ok", value: { ...request, program, args, env } };
}
