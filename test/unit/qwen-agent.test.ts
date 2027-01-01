import { DefaultAgent, type AgentEvent, FormatError } from "../../site/agent";
import { QwenModelAdapter, systemTemplate, type InferenceRequest, type Completion } from "../../site/ui/qwen-model";
import { BrowserEnvironment } from "../../site/ui/browser-environment";
import { ConversationContext, fitContext } from "../../site/ui/context";

const block = (code: string) => "<run>\n" + code + "\n</run>";
const answer = (content: string): Completion => ({ type: "done", content, input: 20, output: 7 });

function visit(...responses: string[]) {
  const requests: InferenceRequest[] = [];
  const events: AgentEvent[] = [];
  const model = new QwenModelAdapter(async request => {
    requests.push(request);
    if (!responses.length) throw new Error("Unexpected extra inference");
    return answer(responses.shift()!);
  }, () => "Qwen3.5 9B");
  const env = new BrowserEnvironment({});
  const context = new ConversationContext();
  const agent = new DefaultAgent(model, env, context, { systemTemplate }, event => events.push(event), () => 0);
  const controller = new AbortController();
  return {
    agent, events, requests, controller, model, env, context,
    send: (user: string) => agent.run(user, controller.signal, { resume: true }),
  };
}

test("conversation reaches Qwen verbatim, even a long slash message, and ordinary code stays text", async () => {
  const example = "```javascript\n<run>agent.state.ran = true</run>\n```\n~~~\n<run>throw 1</run>\n~~~";
  const user = "/imagine " + "🦜".repeat(610);
  const { agent, requests, send, events } = visit(example, "And a second example!");
  await send(user);
  await send("Again");
  expect(requests).toHaveLength(2);
  expect(requests[1]?.messages).toEqual([
    { role: "user", content: user },
    { role: "assistant", content: example },
    { role: "user", content: "Again" },
  ]);
  expect(agent.state).toEqual({});
  expect(events.flatMap(e => e.kind === "message" && e.message.role === "exit" ? [e.message.extra.submission] : [])).toEqual([example, "And a second example!"]);
});

test("a live harness edit changes the very next step, with ordered actions and real error feedback", async () => {
  const edit = block([
    "agent.system = 'New system';",
    "tools.count = n => agent.state.count = (agent.state.count || 0) + n;",
    "const step = agent.step.bind(agent);",
    "agent.step = signal => { tools.count(1); return step(signal); };",
    "console.log('installed'); return await Promise.resolve(tools.count(2));",
  ].join("\n"));
  const failure = block("throw new Error('missing tab')");
  const { send, requests, events, agent } = visit(edit + "\n" + failure, block("return tools.count(5)"), "Eight.");
  await send("Give yourself a counter");
  expect(requests[1]?.system).toBe("New system");
  expect(requests[1]?.messages.at(-1)).toEqual({ role: "observation", content: "installed\n2\nERROR missing tab" });
  expect(requests[2]?.messages.at(-1)).toEqual({ role: "observation", content: "8" });
  expect(agent.state.count).toBe(9);
  const calls = events.flatMap(e => e.kind === "message" && e.message.role === "assistant" ? e.message.extra.actions.map(c => c.id) : []);
  expect(new Set(calls).size).toBe(3);
  const results = agent.serialize().messages.flatMap(message =>
    message.role === "observation" ? message.extra?.results ?? [] : []);
  expect(results.map(result => result.id)).toEqual(calls);
  expect(results.map(result => result.failed)).toEqual([false, true, false]);
  expect(events.filter(e => e.kind === "result").map(e => e.call.id)).toEqual(calls);
  expect(events.filter(e => e.kind === "result").map(e => e.failed)).toEqual([false, true, false]);
});

test("a malformed batch executes nothing, reports its format error and accepts a correction", async () => {
  const { agent, send, requests } = visit(block("agent.state.partial = true") + "\n<run>\nreturn", "Corrected.");
  await send("Try it");
  expect(agent.state).toEqual({});
  expect(requests[1]?.messages.at(-1)?.content).toContain("complete");
});

test("a completion at the token limit is never a command even when a block looks complete", async () => {
  const { agent, send, model } = visit();
  model.infer = async () => ({ ...answer(block("agent.state.ran = true")), truncated: true });
  await expect(send("Test")).resolves.toEqual({ exit_status: "TokenLimit", submission: "" });
  expect(agent.state).toEqual({});
});

test("Stop keeps completed actions, identifies the interrupted one and skips the rest of the batch", async () => {
  const entered = Promise.withResolvers<void>();
  const { agent, controller, send, requests } = visit(
    [
      block("agent.state.revision = 10; return 'Saved revision 10'"),
      block("tools.enter(); await new Promise(() => {})"),
      block("agent.state.late = true"),
    ].join("\n"),
    "The first save finished.",
  );
  agent.tools = { enter: entered.resolve };
  const run = send("Wait");
  await entered.promise;
  controller.abort(new Error("Stopped"));
  await expect(run).resolves.toEqual({ exit_status: "Interrupted", submission: "" });
  expect(requests).toHaveLength(1);
  expect(agent.state).toEqual({ revision: 10 });
  const messages = agent.serialize().messages;
  const assistant = messages.find(m => m.role === "assistant")!;
  const observation = messages.find(m => m.role === "observation")!;
  expect(observation.extra?.results).toEqual([
    { id: assistant.extra.actions[0]!.id, failed: false, text: "Saved revision 10" },
    { id: assistant.extra.actions[1]!.id, failed: true, text: expect.stringContaining("Interrupted at action 2 of 3") },
  ]);
  await agent.run("What finished?", undefined, { resume: true });
  expect(requests[1]?.messages.at(-2)?.content).toMatch(/Saved revision 10.*Interrupted at action 2 of 3/s);
});

test("a late completion cannot execute an action after Stop", async () => {
  const done = Promise.withResolvers<Completion>();
  const { agent, send, controller, model } = visit();
  model.infer = () => done.promise;
  const run = send("Wait");
  controller.abort(new Error("Stopped"));
  await expect(run).resolves.toEqual({ exit_status: "Interrupted", submission: "" });
  done.resolve(answer(block("agent.state.late = true")));
  expect(agent.state).toEqual({});
});

test("a stalled trajectory writer cannot hold the turn after Stop", async () => {
  const entered = Promise.withResolvers<void>();
  const { agent, send, controller } = visit("Ready", "Back");
  agent.output = () => {
    entered.resolve();
    return new Promise<void>(() => {});
  };
  const run = send("Wait");
  await entered.promise;
  controller.abort(new Error("Stopped"));
  await expect(run).resolves.toMatchObject({ exit_status: "Interrupted" });
  expect(agent.serialize().info.exit_status).toBe("Interrupted");
  agent.output = undefined;
  await expect(agent.run("Continue")).resolves.toMatchObject({ submission: "Back" });
});

test("fit whole chat exchanges, keeping the latest request, action and a readable part of a huge result", async () => {
  const engine = { tokenize: async (text: string) => new Int32Array(text.length) };
  const request: InferenceRequest = {
    system: "system", max: 4096, temperature: 0,
    messages: [
      { role: "user", content: "before".repeat(1900) },
      { role: "assistant", content: "reply" },
      { role: "user", content: "now" },
      { role: "assistant", content: "inspect" },
      { role: "observation", content: "result ".repeat(4000) },
    ],
  };
  const { messages, context } = await fitContext(engine, request);
  expect(messages.map(m => m.role)).toEqual(["system", "user", "assistant", "user"]);
  expect(messages[1]?.content).toBe("now");
  expect(messages[2]?.content).toBe("inspect");
  expect(messages[3]?.content).toMatch(/^<tool_response>\nresult .*Shortened/s);
  expect(context + request.max).toBeLessThanOrEqual(16384);
  expect(request.messages.at(-1)?.content.length).toBe(28000);
});

test("model, environment and context can all be changed from within an action", async () => {
  const install = block([
    "agent.context.mode = 'full';",
    "agent.model.config.temperature = 0.25;",
    "agent.model.parse = text => text === 'next' ? { actions: ['selected'] } : { actions: [], prose: text };",
    "agent.env.execute = async ({code}) => ({text: 'custom ' + code, failed: false});",
    "agent.model.formatObservationMessages = (message, outputs, vars) => outputs.length",
    "  ? [{role: 'observation', content: vars.model + ' ' + outputs[0].text}]",
    "  : [{role: 'exit',content:'done',extra:{exit_status:'Submitted',submission:message.content}}];",
  ].join("\n"));
  const { send, requests } = visit(install, "next", "done");
  await expect(send("install")).resolves.toEqual({ exit_status: "Submitted", submission: "done" });
  expect(requests[1]).toMatchObject({ mode: "full", temperature: 0.25 });
  expect(requests[2]?.messages.at(-1)?.content).toBe("Qwen3.5 9B custom selected");
});

test("a fresh task renders strict templates and records every step including the final exit", async () => {
  const { agent, requests } = visit(block("return 42"), "forty-two", "another reply");
  const saves: ReturnType<DefaultAgent["serialize"]>[] = [];
  agent.output = trajectory => { saves.push(trajectory); };
  agent.config.systemTemplate = "{{model}} {{project.title}}";
  agent.config.instanceTemplate = "Request {{task}}";
  await agent.run("{{untouched}}", undefined, { project: { title: "Garden" } });
  expect(requests[0]).toMatchObject({
    system: "Qwen3.5 9B Garden", messages: [{ role: "user", content: "Request {{untouched}}" }],
  });
  expect(saves.map(s => s.messages.at(-1)?.role)).toEqual(["observation", "exit"]);
  expect(JSON.parse(JSON.stringify(saves[1]))).toMatchObject({
    trajectory_format: "mini-swe-agent-1.1",
    info: {
      model_stats: { api_calls: 2, instance_cost: 0 },
      exit_status: "Submitted", submission: "forty-two",
      config: { environment: { type: "browser" }, context: { mode: "fit" }, model: { model: "Qwen3.5 9B" } },
    },
  });
  await agent.run("new task");
  expect(requests[2]?.messages).toEqual([{role: "user", content: "Request new task"}]);
  expect(saves[1]?.messages.map(m => m.role)).toEqual(["system", "user", "assistant", "observation", "assistant", "exit"]);
  agent.config.systemTemplate = "{{unknown}}";
  await expect(agent.run("broken")).rejects.toThrow("Unknown template variable");
});

test("format failures retain billed messages and only consecutive failures reach the limit", async () => {
  const { agent, model } = visit("<run>", block("return 1"), "", "<run>");
  agent.config.maxConsecutiveFormatErrors = 2;
  const query = model.query.bind(model);
  model.query = async context => {
    try {
      return await query(context);
    } catch (error) {
      if (error instanceof FormatError && error.messages[0]?.role === "assistant") error.messages[0].extra.cost = 0.25;
      throw error;
    }
  };
  await expect(agent.run("attempt")).resolves.toMatchObject({ exit_status: "RepeatedFormatError" });
  expect(agent.serialize().info.model_stats).toEqual({ instance_cost: 0.75, api_calls: 4 });
});

test("step, cost and elapsed time limits apply before another query", async () => {
  for (const limit of ["steps", "cost", "time"]) {
    const { agent, model, requests } = visit(block("return 1"));
    const query = model.query.bind(model);
    model.query = async context => {
      const reply = await query(context);
      if (limit === "cost") reply.extra.cost = agent.config.costLimit;
      if (limit === "steps") agent.config.stepLimit = 1;
      if (limit === "time") {
        agent.config.wallTimeLimitSeconds = 10;
        agent.now = () => 11_000;
      }
      return reply;
    };
    expect((await agent.run(limit)).exit_status).toBe(limit === "time" ? "TimeExceeded" : "LimitsExceeded");
    expect(requests).toHaveLength(1);
  }
});

test("unhandled inference errors leave a saved exit and propagate to the owner", async () => {
  const { agent } = visit();
  let saved;
  agent.output = trajectory => { saved = trajectory.messages.at(-1); };
  await expect(agent.run("missing")).rejects.toThrow("Unexpected extra inference");
  expect(saved).toMatchObject({
    role: "exit", extra: { exit_status: "Error", exception_str: "Unexpected extra inference" },
  });
});

test("successful repeated actions can continue beyond twelve steps", async () => {
  const { agent } = visit(...Array<string>(15).fill(block("return 'more'")), "finished");
  await expect(agent.run("keep going")).resolves.toEqual({ exit_status: "Submitted", submission: "finished" });
  expect(agent.nCalls).toBe(16);
});

test("a huge result does not evict the whole last conversation, while full mode reports overflow", async () => {
  const engine = { tokenize: async (text: string) => new Int32Array(text.length) };
  const request: InferenceRequest = {
    system: "system", max: 4096, temperature: 0,
    messages: [
      { role: "user", content: "What is open?" },
      { role: "assistant", content: block("return document.body") },
      { role: "observation", content: "markup".repeat(5000) },
      { role: "assistant", content: "A calendar" },
      { role: "user", content: "Give it a title" },
    ],
  };
  const { messages } = await fitContext(engine, request);
  expect(messages.map(m => m.content)).toEqual(["system", "What is open?", "A calendar", "Give it a title"]);
  await expect(fitContext(engine, { ...request, mode: "full" })).rejects.toThrow("full conversation");
});
