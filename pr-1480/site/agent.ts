// TypeScript port of mini-swe-agent's DefaultAgent. See MINI-SWE-AGENT-LICENSE.
// https://github.com/SWE-agent/mini-swe-agent/blob/eea7bc9f9c5eed05a176203c4eb8734c95d26e1e/src/minisweagent/agents/default.py
import { diagnosticMessage } from "../src/utils/describe-value";

export interface Action { id: string; code: string }
export interface Output { text: string; failed: boolean }
export interface Assistant {
  role: "assistant";
  content: string;
  extra: {
    id: string;
    actions: Action[];
    prose: string;
    input: number;
    output: number;
    cost: number;
    truncated?: boolean;
  };
}
export type Exit = { role: "exit"; content: string; extra: {
  exit_status: string; submission: string; exception_str?: string; traceback?: string;
} };
export type Message =
  | { role: "system" | "user"; content: string }
  | Assistant
  | { role: "observation"; content: string; formatError?: boolean; extra?: { results: (Output & { id: string })[] } }
  | Exit;

export type AgentEvent =
  | { kind: "message"; message: Message }
  | { kind: "pending"; call: Action }
  | { kind: "result"; call: Action } & Output;

type Variables = Record<string, unknown>;
export interface Model {
  query(context: Context): Promise<Assistant>;
  formatMessage(role: "system" | "user", content: string): Message;
  formatObservationMessages(message: Assistant, outputs: Output[], variables: Variables): Message[];
  getTemplateVars(): Variables;
  serialize(): object;
}
export interface Environment {
  tools: object;
  execute(action: Action, agent: DefaultAgent, signal: AbortSignal): Promise<Output>;
  getTemplateVars(): Variables;
  serialize(): object;
}
export interface Context {
  system: string;
  messages: { role: "user" | "assistant" | "observation"; content: string }[];
  mode?: "fit" | "full";
}
export interface ContextManager {
  select(agent: DefaultAgent): Context;
  serialize(): object;
}

export interface AgentConfig {
  systemTemplate: string;
  instanceTemplate: string;
  stepLimit: number;
  costLimit: number;
  wallTimeLimitSeconds: number;
  maxConsecutiveFormatErrors: number;
}

export function exit(exit_status: string, submission = "", content = exit_status): Exit {
  return { role: "exit", content, extra: { exit_status, submission } };
}

// Flow events carry the exact messages to append, including any billed response.
export class InterruptAgentFlow extends Error {
  constructor(public messages: Message[]) {
    super(messages.at(-1)?.content);
  }
}
export class FormatError extends InterruptAgentFlow {}

// [LAW:single-enforcer] The model, actions and trajectory writer are
// editable. Stop releases the caller even when an extension ignores it.
export async function interruptible<T>(signal: AbortSignal, work: Promise<T>) {
  const stopped = Promise.withResolvers<never>();
  const abort = () => stopped.reject(signal.reason);
  if (signal.aborted) abort();
  else signal.addEventListener("abort", abort, { once: true });
  try {
    return await Promise.race([stopped.promise, work]);
  } finally {
    signal.removeEventListener("abort", abort);
  }
}

// [LAW:one-source-of-truth] Actions get this live object. The next step
// dispatches through it again, so a change can take effect within a turn.
export class DefaultAgent {
  config: AgentConfig;
  messages: Message[] = [];
  extraTemplateVars: Variables = {};
  state: Variables = {};
  last: unknown;
  cost = 0;
  nCalls = 0;
  nConsecutiveFormatErrors = 0;
  started = 0;
  output?: (trajectory: ReturnType<DefaultAgent["serialize"]>) => void | Promise<void>;

  constructor(
    public model: Model,
    public env: Environment,
    public context: ContextManager,
    config: Pick<AgentConfig, "systemTemplate"> & Partial<AgentConfig>,
    public emit: (event: AgentEvent) => void = () => {},
    public now: () => number = Date.now,
  ) {
    this.config = {
      instanceTemplate: "{{task}}", stepLimit: 0, costLimit: 3,
      wallTimeLimitSeconds: 0, maxConsecutiveFormatErrors: 3, ...config,
    };
  }

  get tools() { return this.env.tools; }
  set tools(value: object) { this.env.tools = value; }
  get system() { return this.messages[0]?.content ?? this.config.systemTemplate; }
  set system(text: string) {
    this.config.systemTemplate = text;
    if (this.messages[0]?.role === "system") this.messages[0].content = text;
  }

  getTemplateVars() {
    return {
      ...this.config, ...this.env.getTemplateVars(), ...this.model.getTemplateVars(),
      n_model_calls: this.nCalls, model_cost: this.cost,
      elapsed_seconds: Math.floor((this.now() - this.started) / 1000),
      ...this.extraTemplateVars,
    };
  }

  renderTemplate(template: string) {
    const variables: Variables = this.getTemplateVars();
    return template.replace(/\{\{\s*([\w.]+)\s*\}\}/g, (_, name: string) => {
      let value: unknown = variables;
      for (const part of name.split(".")) {
        if (!value || !Object.hasOwn(value, part)) throw new Error("Unknown template variable " + name);
        value = (value as Variables)[part];
      }
      return String(value);
    });
  }

  addMessages(...messages: Message[]) {
    for (const message of messages) {
      this.messages.push(message);
      if (message.role === "assistant") this.cost += message.extra.cost;
      this.emit({ kind: "message", message });
    }
    return messages;
  }

  handleUncaughtException(error: unknown) {
    const message = exit(error instanceof Error ? error.name : "Error", "", diagnosticMessage(error));
    message.extra.exception_str = message.content;
    if (error instanceof Error) message.extra.traceback = error.stack;
    this.addMessages(message);
  }

  // The upstream entry point starts a fresh task. The terminal opts into
  // continuation, retaining the previous conversation and its exit records.
  async run(task = "", signal = new AbortController().signal, { resume = false, ...vars }: Variables & { resume?: boolean } = {}) {
    if (!resume) {
      this.messages = [];
      this.nCalls = this.cost = 0;
    }
    this.started = this.now();
    this.nConsecutiveFormatErrors = 0;
    Object.assign(this.extraTemplateVars, { task }, vars);
    const system = this.model.formatMessage("system", this.renderTemplate(this.config.systemTemplate));
    if (this.messages[0]?.role === "system") this.messages[0] = system;
    else this.addMessages(system);
    this.addMessages(this.model.formatMessage("user", this.renderTemplate(this.config.instanceTemplate)));
    for (;;) {
      try {
        signal.throwIfAborted();
        await this.step(signal);
        this.nConsecutiveFormatErrors = 0;
      } catch (error) {
        if (signal.aborted) {
          this.addMessages(exit("Interrupted", "", diagnosticMessage(signal.reason)));
        } else if (error instanceof FormatError) {
          this.addMessages(...error.messages);
          this.nConsecutiveFormatErrors++;
          const limit = this.config.maxConsecutiveFormatErrors;
          if (limit > 0 && this.nConsecutiveFormatErrors >= limit)
            this.addMessages(exit("RepeatedFormatError", "", "Qwen sent " + limit + " malformed responses in a row."));
        } else if (error instanceof InterruptAgentFlow) {
          this.addMessages(...error.messages);
        } else {
          this.handleUncaughtException(error);
          throw error;
        }
      } finally {
        const alreadyStopped = signal.aborted;
        try {
          await interruptible(signal, this.save());
        } catch (error) {
          if (!signal.aborted) throw error;
          if (!alreadyStopped) this.addMessages(exit("Interrupted", "", diagnosticMessage(signal.reason)));
        }
      }
      const end = this.messages.at(-1);
      if (end?.role === "exit") return end.extra;
    }
  }

  async step(signal: AbortSignal): Promise<Message[]> {
    return this.executeActions(await this.query(signal), signal);
  }

  async query(signal: AbortSignal) {
    const { stepLimit, costLimit, wallTimeLimitSeconds } = this.config;
    if ((stepLimit > 0 && this.nCalls >= stepLimit) || (costLimit > 0 && this.cost >= costLimit))
      throw new InterruptAgentFlow([exit("LimitsExceeded")]);
    if (wallTimeLimitSeconds > 0 && this.now() - this.started >= wallTimeLimitSeconds * 1000)
      throw new InterruptAgentFlow([exit("TimeExceeded")]);
    this.nCalls++;
    const response = await interruptible(signal, this.model.query(this.context.select(this)));
    signal.throwIfAborted();
    this.addMessages(response);
    return response;
  }

  async executeActions(message: Assistant, signal: AbortSignal) {
    const outputs: Output[] = [];
    const actions = message.extra.actions;
    const observe = () => this.addMessages(...this.model.formatObservationMessages(message, outputs, this.getTemplateVars()));
    try {
      for (const call of actions) {
        signal.throwIfAborted();
        this.emit({ kind: "pending", call });
        const output = await interruptible(signal, this.env.execute(call, this, signal));
        signal.throwIfAborted();
        this.emit({ kind: "result", call, ...output });
        outputs.push(output);
      }
    } catch (error) {
      // [LAW:nothing-unseen] Stop cannot undo earlier calls. Keep their
      // results and identify where execution stopped for the next turn.
      if (signal.aborted) {
        outputs.push({
          failed: true,
          text: `Interrupted at action ${outputs.length + 1} of ${actions.length}. Later actions did not run.`,
        });
        observe();
      }
      throw error;
    }
    return observe();
  }

  serialize() {
    const last = this.messages.at(-1);
    const result = last?.role === "exit" ? last.extra : undefined;
    return {
      info: {
        model_stats: { instance_cost: this.cost, api_calls: this.nCalls },
        config: { agent: { ...this.config }, agent_type: "DefaultAgent",
          model: this.model.serialize(), environment: this.env.serialize(), context: this.context.serialize() },
        exit_status: result?.exit_status ?? "", submission: result?.submission ?? "",
      },
      messages: structuredClone(this.messages),
      trajectory_format: "mini-swe-agent-1.1",
    };
  }

  async save() {
    const trajectory = this.serialize();
    await this.output?.(trajectory);
    return trajectory;
  }
}
