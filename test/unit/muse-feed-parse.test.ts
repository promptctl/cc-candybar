import {
  hookOf,
  musePaneId,
  parseMuseSession,
  tmuxEnvValue,
  translatedTranscript,
} from "../../src/muse-feed/parse";

const line = (payload_type: string, payload: unknown): string =>
  JSON.stringify({ payload_type, payload });

const LOG = [
  line("runtime.session.metadata", {
    kind: "metadata",
    record: { workspace_root: "/work/proj", provider_id: "meta" },
  }),
  line("runtime.session.route_facts", {
    kind: "route_facts",
    record: {
      cwd: "/work/proj/sub",
      pid: 4242,
      tmux_pane: "$3:@5.%5",
      tmux_socket_path: "/tmp/tmux.sock",
    },
  }),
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
      pid: 4242,
      pane: { socketPath: "/tmp/tmux.sock", pane: "$3:@5.%5" },
      model: { id: "muse-wonder-1.0", displayName: "Wonder" },
      busy: false,
    });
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
  const completed = JSON.stringify({
    payload_type: "runtime.session",
    sequence: 68,
    recorded_at: 1796805880563785,
    payload: {
      kind: "run",
      run_id: "r1",
      event: {
        kind: "model_completed",
        usage: {
          input_tokens: 57374,
          output_tokens: 234,
          cache_write_tokens: 10,
          cache_read_tokens: 13172,
        },
      },
    },
  });

  it("collects usage with Muse's own key spellings", () => {
    const state = parseMuseSession([...LOG, completed]);
    expect(state.usage).toEqual([
      {
        id: "muse-68",
        timestampMs: 1796805880563,
        inputTokens: 57374,
        outputTokens: 234,
        cacheCreationTokens: 10,
        cacheReadTokens: 13172,
      },
    ]);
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
          input_tokens: 57374,
          output_tokens: 234,
          cache_creation_input_tokens: 10,
          cache_read_input_tokens: 13172,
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
