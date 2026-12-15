import { createEngine, sprigDicts } from "@promptctl/go-template-js";
import JSON5 from "json5";
import { removeSegmentRef } from "../src/config/json5-edit";
import { qwen, type Observation } from "./activity";

// The guide supplies these readings to both the running bar and the test tool.
export const target = { env: "production", release: "r42", state: "live" };
const current = { env: target.env, release: target.release, status: 200, ms: 86 };
export const probes = [
  { label: "Old release", data: { ...current, release: "r41" }, expect: "previous" },
  { label: "Current", data: current, expect: "verified" },
  { label: "Staging", data: { ...current, env: "staging" }, expect: "pending" },
  { label: "No header", data: { ...current, release: "" }, expect: "unknown" },
  { label: "HTTP 503", data: { ...current, status: 503 }, expect: "failed" },
  { label: "Offline", data: { ...current, status: 0 }, expect: "offline" },
  { label: "Newer release", data: { ...current, release: "r43" }, expect: "previous" },
] as const;

const guard = /(?<=\{\{- else if )[^{}]+?(?= \}\}verified)/;

export function condition(source: string) {
  return source.match(guard)?.[0];
}

// [LAW:one-source-of-truth] Introduce the bug in a copy of the actual
// downloadable recipe. The worker has no project directory or Git checkout.
export function challenge(rollout: string) {
  if (!condition(rollout)) throw new Error("The rollout example is missing its release comparison.");
  const source = ["directory", "gitaculous"].reduce(
    (text, id) => removeSegmentRef(text, ["root"], id) ?? text,
    rollout,
  );
  return source.replace(guard, "eq $d.release $d.release");
}

export function checkRelease(source: string) {
  const engine = createEngine<string>({ fromString: (s) => s, funcs: sprigDicts() });
  const rule = engine.parse(JSON5.parse(source).variables.probeState.template);
  return probes.map(({ label, data, expect }) => {
    const actual = rule
      .evaluate({ plugins: { deploy: { data: target }, health: { data } } })
      .join("")
      .trim();
    return { label, actual, expect, passed: actual === expect };
  });
}

export type Decision = { call: string; input: number; output: number };
export interface Task {
  source: string;
  hint: string;
}
export type Inference = (prompt: string, grammar: string) => Promise<Decision>;
export type Report =
  | { type: "loading"; text: string; progress: number }
  | { type: "call"; event: Observation; call: string; tokens: number }
  | { type: "result"; event: Observation; summary: string; source: string }
  | { type: "done" }
  | { type: "error"; message: string };

// [LAW:single-enforcer] The model can compose a comparison, never run
// arbitrary JS. The decoder and the tool dispatcher share one vocabulary.
const fields = ["release", "env"];
const operators = ["eq", "ne"];
const alternatives = (names: string[]) => names.map((name) => JSON.stringify(name)).join(" | ");

function toolGrammar(available: string[]) {
  return [
    "root ::= " +
      (available.length ? alternatives(available) + " | " : "") +
      '"Edit " op " $d." field " $h." field',
    "op ::= " + alternatives(operators),
    "field ::= " + alternatives(fields),
  ].join("\n");
}

function comparison(call: string) {
  const args = call.match(/^Edit (\w+) \$d\.(\w+) \$h\.(\w+)$/);
  if (!args || !operators.includes(args[1]!) || !fields.includes(args[2]!) || !fields.includes(args[3]!))
    throw new Error("Invalid edit from Qwen: " + call);
  return call.slice("Edit ".length);
}

const instructions = `Fix a Go template in config.json5. The environment is already checked earlier. The branch "verified" must run only if the two release IDs match.
Choose a tool. Read shows the source. Test runs the fixtures. Edit replaces the comparison in the verified branch.
Fields: $d.release is the desired ID. $h.release is the observed ID. $d.env and $h.env are environment names.
Operators: ne means different, eq means equal. Read and test the file, edit it, then test your change.`;

export async function repair(
  { source, hint }: Task,
  infer: Inference,
  emit: (report: Report) => void,
  now: () => number,
) {
  const history: string[] = [];
  let available = ["Read", "Test"];
  for (let step = 0; step < 7; step++) {
    const prompt = [
      instructions,
      ...(hint ? ["User hint: " + hint] : []),
      ...history,
      "Next tool call:",
    ].join("\n");
    const { call, input, output } = await infer(prompt, toolGrammar(available));
    const edit = available.includes(call) ? null : comparison(call);
    const name = edit ? "Edit" : call;
    const id = "tool-" + step;
    emit({
      type: "call",
      call,
      tokens: input + output,
      event: {
        kind: "response",
        at: now(),
        model: qwen.name,
        request: "req-" + step,
        message: "msg-" + step,
        usage: {
          input_tokens: input,
          output_tokens: output,
          cache_creation_input_tokens: 0,
          cache_read_input_tokens: 0,
        },
        calls: [{ id, name }],
        stop: "tool_use",
      },
    });
    let summary: string;
    let passed = false;
    if (edit !== null) {
      const before = condition(source);
      source = source.replace(guard, () => edit);
      summary =
        before === edit
          ? "No change. Try another comparison."
          : "Updated config.json5. Run Test to check this edit.";
      available = ["Read", "Test"];
    } else if (call === "Read") {
      summary = "config.json5 · {{- else if " + condition(source) + " }}verified {{- else }}previous";
    } else {
      const readings = checkRelease(source);
      const failures = readings.filter((item) => !item.passed);
      passed = failures.length === 0;
      summary = [
        String(readings.length - failures.length) + "/" + readings.length + " passed",
        ...failures.map((f) => f.label + " expected " + f.expect + " but got " + f.actual),
      ].join(" · ");
    }
    available = available.filter((tool) => tool !== call);
    history.push(call + " → " + summary);
    emit({ type: "result", event: { kind: "result", at: now(), ids: [id] }, summary, source });
    if (passed) return;
  }
  throw new Error("Qwen used all seven tool calls without a passing test run. Inspect the patch or retry.");
}
