import type { Act } from "../../renderer-interface/interface.js";
import type { Asked } from "../../utils/outcome.js";

export type RequestedRun = Extract<Act, { kind: "run" }>;

// [LAW:types-are-the-program] A launch takes decoded arguments.
export type RunAct = Omit<RequestedRun, "evaluated"> & {
  readonly program: string;
  readonly args: readonly string[];
  readonly env: Readonly<Record<string, string>>;
};

// [LAW:parse-dont-validate] What a run's clicked link carries of the draw's
// evaluation, decoded into the invocation the launch edge takes, or why it
// cannot be.
export function decodeRun(pending: RequestedRun): Asked<RunAct> {
  const { evaluated, ...request } = pending;
  const { action } = request;
  let drawn: unknown;
  try {
    drawn = JSON.parse(evaluated);
  } catch {
    return {
      kind: "failed",
      reason: `run ${action}: what the link carries is not JSON`,
    };
  }
  if (
    drawn === null ||
    typeof drawn !== "object" ||
    !("run" in drawn) ||
    !("env" in drawn) ||
    !Array.isArray(drawn.run) ||
    drawn.env === null ||
    typeof drawn.env !== "object" ||
    Array.isArray(drawn.env)
  ) {
    return {
      kind: "failed",
      reason: `run ${action}: malformed arguments or environment`,
    };
  }
  const argv: readonly unknown[] = drawn.run;
  const env: Array<[string, unknown]> = Object.entries(drawn.env);
  const stringPair = (item: [string, unknown]): item is [string, string] =>
    typeof item[1] === "string";
  if (!argv.every((arg) => typeof arg === "string") || !env.every(stringPair))
    return {
      kind: "failed",
      reason: `run ${action}: malformed arguments or environment`,
    };
  const [program, ...args] = argv;
  if (program === undefined || program === "")
    return {
      kind: "failed",
      reason: `run ${action}: the program evaluated to nothing`,
    };
  return {
    kind: "ok",
    value: { ...request, program, args, env: Object.fromEntries(env) },
  };
}
