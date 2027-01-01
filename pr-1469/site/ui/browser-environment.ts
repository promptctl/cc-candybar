import { diagnosticMessage } from "../../src/utils/describe-value";
import type { Action, DefaultAgent, Environment, Output } from "../agent";

function describe(value: unknown): string {
  if (typeof value === "string") return value;
  if (value instanceof Error) return diagnosticMessage(value);
  if (value && typeof value === "object" && "outerHTML" in value) return String(value.outerHTML);
  try {
    return JSON.stringify(value, (_, v) => typeof v === "bigint" ? String(v) : v) ?? String(value);
  } catch {
    return String(value);
  }
}

// [LAW:effects-at-boundaries] JavaScript runs in the page's realm. The
// worker handles inference alone and has no DOM or user activation.
const AsyncFunction: new (...body: string[]) => (...args: unknown[]) => Promise<unknown> =
  Object.getPrototypeOf(async () => {}).constructor;

export class BrowserEnvironment implements Environment {
  constructor(public tools: object) {}

  getTemplateVars() { return { tools: Object.keys(this.tools).join(", ") }; }
  serialize() { return { type: "browser", tools: Object.keys(this.tools) }; }

  async execute({ code }: Action, agent: DefaultAgent, signal: AbortSignal): Promise<Output> {
    const lines: string[] = [];
    const log = (...args: unknown[]) => lines.push(args.map(describe).join(" "));
    try {
      agent.last = await this.evaluate(code, agent, signal, log);
      if (agent.last !== undefined) log(agent.last);
      return { text: lines.length ? lines.join("\n") : "Ran successfully (no output).", failed: false };
    } catch (error) {
      signal.throwIfAborted();
      log("ERROR", diagnosticMessage(error));
      return { text: lines.join("\n"), failed: true };
    }
  }

  async evaluate(code: string, agent: DefaultAgent, signal: AbortSignal, log: (...args: unknown[]) => void) {
    signal.throwIfAborted();
    const run = new AsyncFunction("agent", "tools", "signal", "console", code);
    const output = Object.assign(Object.create(console), { log, info: log, warn: log, error: log });
    // [LAW:no-ambient-temporal-coupling] A promise from page code can wait
    // forever. Stop releases the turn even if that promise ignores its signal.
    const stopped = Promise.withResolvers<never>();
    const abort = () => stopped.reject(signal.reason);
    signal.addEventListener("abort", abort, { once: true });
    try {
      return await Promise.race([run(agent, this.tools, signal, output), stopped.promise]);
    } finally {
      signal.removeEventListener("abort", abort);
    }
  }
}
