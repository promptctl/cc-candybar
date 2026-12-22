import {
  hookOf,
  musePaneId,
  parseMuseSession,
  tmuxEnvValue,
  translatedTranscript,
} from "../../src/muse-feed/parse";
import { museRecord as line } from "../helpers/muse-log";

// When the log named its process: Muse stamps records in microseconds.
const NAMED_AT_MS = Date.UTC(2026, 11, 20, 21, 56, 10, 953);
const NAMED_AT = { recorded_at: NAMED_AT_MS * 1000 + 882 };

const LOG = [
  line("runtime.session.metadata", {
    kind: "metadata",
    record: { workspace_root: "/work/proj", provider_id: "meta" },
  }),
  line(
    "runtime.session.route_facts",
    {
      kind: "route_facts",
      record: {
        cwd: "/work/proj/sub",
        pid: 4242,
        tmux_pane: "$3:@5.%5",
        tmux_socket_path: "/tmp/tmux.sock",
      },
    },
    NAMED_AT,
  ),
  line("run.model.configured", {
    kind: "run_model",
    record: { model_id: "muse-wonder-1.0", display_label: "Wonder" },
  }),
  line("session.name.changed", { new_name: "woodland", session_id: "s-1" }),
];

describe("parseMuseSession", () => {
  it("reads workspace, model, pane and name from the records", () => {
    const state = parseMuseSession(LOG);
    expect(state).toMatchObject({
      sessionId: "s-1",
      name: "woodland",
      workspaceRoot: "/work/proj",
      cwd: "/work/proj/sub",
      process: { kind: "named", pid: 4242, namedAtMs: NAMED_AT_MS },
      pane: { socketPath: "/tmp/tmux.sock", pane: "$3:@5.%5" },
      model: { id: "muse-wonder-1.0", displayName: "Wonder" },
      busy: false,
    });
  });

  // [LAW:parse-dont-validate] The pid finds the session's launch and is
  // probed for its life, so only a process id is taken as one.
  it("takes as the session's process only a pid a process can have", () => {
    const routed = (pid: unknown) =>
      line(
        "runtime.session.route_facts",
        { kind: "route_facts", record: { cwd: "/work/proj/sub", pid } },
        NAMED_AT,
      );
    expect(parseMuseSession([routed(0)]).process).toBeUndefined();
    expect(parseMuseSession([routed(-1)]).process).toBeUndefined();
    expect(parseMuseSession([routed(1.5)]).process).toBeUndefined();
    expect(parseMuseSession([...LOG, routed(2 ** 60)]).process).toEqual({
      kind: "named",
      pid: 4242,
      namedAtMs: NAMED_AT_MS,
    });
  });

  // [LAW:parse-dont-validate] The moment the log named its process is what
  // tells that process from a later one holding its pid, so a naming with no
  // readable moment says why, apart from a log that names none yet.
  it("names a process only with the moment its log named it", () => {
    const routed = (envelope: Record<string, unknown>) =>
      line(
        "runtime.session.route_facts",
        { kind: "route_facts", record: { pid: 4242 } },
        envelope,
      );
    expect(parseMuseSession([routed({})]).process).toEqual({
      kind: "unread",
      reason:
        "the record naming its process 4242 has no time it was recorded: undefined",
    });
    expect(
      parseMuseSession([routed({ recorded_at: "soon" })]).process,
    ).toMatchObject({ kind: "unread" });
    expect(parseMuseSession([]).process).toBeUndefined();
  });

  it("is busy between a run's started and terminal records", () => {
    const started = line("runtime.session", {
      kind: "run",
      run_id: "r1",
      event: { kind: "started" },
    });
    const terminal = line("runtime.session", {
      kind: "run",
      run_id: "r1",
      event: { kind: "terminal", terminal: "completed" },
    });
    expect(parseMuseSession([...LOG, started]).busy).toBe(true);
    expect(parseMuseSession([...LOG, started, terminal]).busy).toBe(false);
  });

  // Muse 1.5's own records: the model rides the session's metadata, written
  // again once a login names it, and a reconfigure's effective choice.
  it("reads the model from the metadata and the latest reconfigure", () => {
    const metadata = (model_id: string) =>
      line("runtime.session.metadata", {
        kind: "metadata",
        record: { workspace_root: "/work/proj", provider_id: "meta", model_id },
      });
    const reconfigured = line("runtime.model_reconfigure.completed", {
      kind: "model_reconfigure",
      record: {
        apply_outcome: "completed",
        previous: { model_id: "muse-wonder-1.0", display_label: "" },
        effective: { model_id: "muse-spark-2.0", display_label: "Spark" },
      },
    });
    const started = LOG.slice(1, 2);
    expect(parseMuseSession([...started, metadata("")]).model).toBeUndefined();
    expect(
      parseMuseSession([...started, metadata(""), metadata("muse-wonder-1.0")])
        .model,
    ).toEqual({ id: "muse-wonder-1.0", displayName: "muse-wonder-1.0" });
    expect(
      parseMuseSession([...started, metadata("muse-wonder-1.0"), reconfigured])
        .model,
    ).toEqual({ id: "muse-spark-2.0", displayName: "Spark" });
  });

  // `/new` ends the session and opens the next in the same process; a resume
  // opens the ended one again.
  it("has ended once its log says so, until it is opened again", () => {
    const end = line("session.end", {
      kind: "session_end",
      record: { session_id: "s-1", exit_reason: "clean" },
    });
    const reopened = line("session.opened.observed", {
      kind: "session_opened",
      record: { session_id: "s-1", resume: true },
    });
    expect(parseMuseSession(LOG).ended).toBe(false);
    expect(parseMuseSession([...LOG, end]).ended).toBe(true);
    expect(parseMuseSession([...LOG, end, reopened]).ended).toBe(false);
  });

  it("skips a half-written trailing line", () => {
    const state = parseMuseSession([...LOG, '{"payload_type":"run.model']);
    expect(state.model?.id).toBe("muse-wonder-1.0");
  });
});

describe("hookOf", () => {
  it("builds the delivery payload with the agent named", () => {
    expect(hookOf(parseMuseSession(LOG), "s-1")).toEqual({
      session_id: "s-1",
      transcript_path: "",
      cwd: "/work/proj/sub",
      model: { id: "muse-wonder-1.0", display_name: "Wonder" },
      workspace: { current_dir: "/work/proj/sub", project_dir: "/work/proj" },
      session_name: "woodland",
      feeder: { name: "muse", pid: 4242 },
    });
  });

  it("is null until the log names a workspace and a model", () => {
    expect(hookOf(parseMuseSession(LOG.slice(0, 1)), "s-1")).toBeNull();
  });
});

describe("usage translation", () => {
  // A completed model's record, with its usage in Muse's spelling.
  const completedWith = (sequence: number, usage: unknown): string =>
    line(
      "runtime.session",
      {
        kind: "run",
        run_id: "r1",
        event: { kind: "model_completed", usage },
      },
      { sequence, recorded_at: 1796805880563785 },
    );
  // In the shape muse-wonder-1.0 reports a turn: the input counts the whole
  // prompt, the cache's share included.
  const completed = completedWith(68, {
    input_tokens: 45219,
    output_tokens: 12,
    cached_tokens: 44916,
    cache_write_tokens: 10,
    cache_read_tokens: 44916,
    reasoning_tokens: 4,
  });

  it("splits the prompt as Claude Code's transcripts do, the cache's share out of the input", () => {
    const state = parseMuseSession([...LOG, completed]);
    expect(state.usage).toEqual([
      {
        id: "muse-68",
        timestampMs: 1796805880563,
        model: "muse-wonder-1.0",
        usage: {
          input_tokens: 293,
          output_tokens: 12,
          cache_creation_input_tokens: 10,
          cache_read_input_tokens: 44916,
        },
      },
    ]);
    expect(state.unreadUsage).toEqual([]);
  });

  it("leaves out a usage it cannot read, and says why", () => {
    const state = parseMuseSession([
      ...LOG,
      // No input written: the cache's share cannot come out of it.
      completedWith(70, { output_tokens: 3, cache_read_tokens: 44916 }),
      // An input counted without its cache, by some other provider or build.
      completedWith(71, {
        input_tokens: 293,
        output_tokens: 3,
        cache_read_tokens: 44916,
      }),
      completedWith(72, { input_tokens: "293", output_tokens: 3 }),
      // A usage that states no counts, and one with none at all.
      completedWith(73, {}),
      completedWith(74, undefined),
      // No moment to place it in a day, and one no date can hold.
      line("runtime.session", {
        kind: "run",
        event: { kind: "model_completed", usage: { input_tokens: 1 } },
      }),
      line(
        "runtime.session",
        {
          kind: "run",
          event: { kind: "model_completed", usage: { input_tokens: 1 } },
        },
        { sequence: 75 },
      ),
      line(
        "runtime.session",
        {
          kind: "run",
          event: { kind: "model_completed", usage: { input_tokens: 1 } },
        },
        { sequence: 76, recorded_at: 1e20 },
      ),
      completed,
    ]);
    expect(state.usage.map((entry) => entry.id)).toEqual(["muse-68"]);
    expect(state.unreadUsage).toEqual([
      "model completion 70 counts 0 input tokens, fewer than the 44916 its cache read and wrote",
      "model completion 71 counts 293 input tokens, fewer than the 44916 its cache read and wrote",
      "model completion 72 has usage whose counts are not numbers",
      "model completion 73 states no usage",
      "model completion 74 states no usage",
      "a model completion has no sequence",
      "model completion 75 has no time it was recorded: undefined",
      "model completion 76 has no time it was recorded: 100000000000000000000",
    ]);
  });

  // [LAW:one-source-of-truth] A completion is priced by the model it ran on,
  // whatever the session runs on later.
  it("names on each line the model in effect when it completed", () => {
    const reconfigured = line("runtime.model_reconfigure.completed", {
      kind: "model_reconfigure",
      record: {
        apply_outcome: "completed",
        effective: { model_id: "muse-spark-2.0", display_label: "Spark" },
      },
    });
    const state = parseMuseSession([
      ...LOG,
      completed,
      reconfigured,
      completedWith(69, { input_tokens: 5, output_tokens: 1 }),
    ]);
    expect(
      translatedTranscript(state)
        .split("\n")
        .map((entry) => JSON.parse(entry).message.model),
    ).toEqual(["muse-wonder-1.0", "muse-spark-2.0"]);
  });

  it("writes transcript lines the daemon's folds read", () => {
    const state = parseMuseSession([...LOG, completed]);
    const lines = translatedTranscript(state).split("\n");
    expect(JSON.parse(lines[0]!)).toEqual({
      type: "assistant",
      timestamp: new Date(1796805880563).toISOString(),
      message: {
        id: "muse-68",
        model: "muse-wonder-1.0",
        usage: {
          input_tokens: 293,
          output_tokens: 12,
          cache_creation_input_tokens: 10,
          cache_read_input_tokens: 44916,
        },
      },
    });
  });
});

describe("musePaneId", () => {
  it("takes the pane id from Muse's spelling", () => {
    expect(musePaneId("$3:@5.%5")).toBe("%5");
    expect(musePaneId("none")).toBeUndefined();
  });
});

describe("tmuxEnvValue", () => {
  it("spells socket,pid,session from tmux's answer", () => {
    expect(tmuxEnvValue("/tmp/tmux-501/default", "93491|$3\n")).toBe(
      "/tmp/tmux-501/default,93491,3",
    );
  });

  it("names no server when the answer is empty or sessionless", () => {
    expect(tmuxEnvValue("/tmp/tmux-501/default", "")).toBeUndefined();
    expect(tmuxEnvValue("/tmp/tmux-501/default", "93491|")).toBeUndefined();
    expect(tmuxEnvValue("/tmp/tmux-501/default", "93491")).toBeUndefined();
  });
});
