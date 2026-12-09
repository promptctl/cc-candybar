import {
  hookOf,
  musePaneId,
  parseMuseSession,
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
      agent: { name: "muse" },
    });
  });

  it("is null until the log names a workspace and a model", () => {
    expect(hookOf(parseMuseSession(LOG.slice(0, 1)), "s-1")).toBeNull();
  });
});

describe("musePaneId", () => {
  it("takes the pane id from Muse's spelling", () => {
    expect(musePaneId("$3:@5.%5")).toBe("%5");
    expect(musePaneId("none")).toBeUndefined();
  });
});
