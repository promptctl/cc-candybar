// What a Muse session's log says of the session, parsed from its records.
// Pure: the feeder (index.ts) owns the file reads and the deliveries; this
// owns only what the records mean.
//
// Record shapes are Muse's own (verified against live logs under
// ~/.local/share/muse/sessions/): every line is an envelope whose
// `payload_type` names the record and whose `payload` carries it.

export interface MusePaneFacts {
  readonly socketPath: string;
  // Muse's own spelling: "$<session>:@<window>.%<pane>".
  readonly pane: string;
}

export interface MuseSessionState {
  readonly sessionId: string | undefined;
  readonly name: string | undefined;
  readonly workspaceRoot: string | undefined;
  readonly cwd: string | undefined;
  readonly model: { readonly id: string; readonly displayName: string } | undefined;
  readonly pid: number | undefined;
  readonly pane: MusePaneFacts | undefined;
  // A run has started and not yet reached its terminal record.
  readonly busy: boolean;
}

const EMPTY: MuseSessionState = {
  sessionId: undefined,
  name: undefined,
  workspaceRoot: undefined,
  cwd: undefined,
  model: undefined,
  pid: undefined,
  pane: undefined,
  busy: false,
};

type Record_ = Readonly<Record<string, unknown>>;

const record = (value: unknown): Record_ | undefined =>
  typeof value === "object" && value !== null && !Array.isArray(value)
    ? (value as Record_)
    : undefined;

const text = (value: unknown): string | undefined =>
  typeof value === "string" && value !== "" ? value : undefined;

// [LAW:dataflow-not-control-flow] One fold over the log's lines: each record
// kind updates the state it names, in the order the log wrote them.
export function parseMuseSession(lines: Iterable<string>): MuseSessionState {
  let state: { -readonly [K in keyof MuseSessionState]: MuseSessionState[K] } =
    { ...EMPTY };
  const openRuns = new Set<string>();
  for (const line of lines) {
    if (line.trim() === "") continue;
    let envelope: Record_ | undefined;
    try {
      envelope = record(JSON.parse(line));
    } catch {
      continue; // a trailing line half-written: the next read takes it whole
    }
    if (envelope === undefined) continue;
    const payload = record(envelope.payload);
    if (payload === undefined) continue;
    const inner = record(payload.record) ?? payload;
    switch (envelope.payload_type) {
      case "runtime.session.metadata": {
        state.workspaceRoot = text(inner.workspace_root) ?? state.workspaceRoot;
        break;
      }
      case "runtime.session.route_facts": {
        state.cwd = text(inner.cwd) ?? state.cwd;
        state.pid =
          typeof inner.pid === "number" ? inner.pid : state.pid;
        const socketPath = text(inner.tmux_socket_path);
        const pane = text(inner.tmux_pane);
        if (socketPath !== undefined && pane !== undefined)
          state.pane = { socketPath, pane };
        break;
      }
      case "session.opened.observed": {
        state.sessionId = text(inner.session_id) ?? state.sessionId;
        state.workspaceRoot = text(inner.workspace_root) ?? state.workspaceRoot;
        break;
      }
      case "session.name.changed": {
        state.name = text(payload.new_name) ?? state.name;
        state.sessionId = text(payload.session_id) ?? state.sessionId;
        break;
      }
      case "run.model.configured": {
        const id = text(inner.model_id);
        if (id !== undefined)
          state.model = {
            id,
            displayName: text(inner.display_label) ?? id,
          };
        break;
      }
      default: {
        // A run's own records: started opens it, terminal closes it.
        if (payload.kind === "run") {
          const event = record(payload.event);
          const runId = text(payload.run_id);
          if (event !== undefined && runId !== undefined) {
            if (event.kind === "started") openRuns.add(runId);
            if (event.kind === "terminal") openRuns.delete(runId);
          }
        }
      }
    }
  }
  state.busy = openRuns.size > 0;
  return state;
}

// The tmux pane id inside Muse's "$<session>:@<window>.%<pane>" spelling.
export const musePaneId = (pane: string): string | undefined => {
  const at = pane.lastIndexOf(".");
  return at === -1 ? undefined : pane.slice(at + 1) || undefined;
};

// The delivery payload for a session, in the shape the statusline client
// speaks (src/utils/claude.ts) with the agent named, so the daemon's
// translation sights it as Muse's (sightingOfHook). Null while the log has
// not yet said where the session works or what runs it: a sighting without
// a workspace or a model would draw a bar that lies.
export function hookOf(
  state: MuseSessionState,
  sessionId: string,
): Record<string, unknown> | null {
  const cwd = state.cwd ?? state.workspaceRoot;
  if (cwd === undefined || state.model === undefined) return null;
  return {
    session_id: sessionId,
    transcript_path: "",
    cwd,
    model: { id: state.model.id, display_name: state.model.displayName },
    workspace: {
      current_dir: cwd,
      project_dir: state.workspaceRoot ?? cwd,
    },
    ...(state.name !== undefined && { session_name: state.name }),
    agent: {
      name: "muse",
      ...(state.pid !== undefined && { pid: state.pid }),
    },
  };
}
