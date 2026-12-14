// What a Muse session's log says of the session, parsed from its records.
// Pure: the feeder (index.ts) owns the file reads and the deliveries; this
// owns only what the records mean.
//
// Record shapes are Muse's own (verified against live logs under
// ~/.local/share/muse/sessions/): every line is an envelope whose
// `payload_type` names the record and whose `payload` carries it.

import { FEEDER_MARKER, MUSE_AGENT_ID } from "../agents/muse.js";

export interface MusePaneFacts {
  readonly socketPath: string;
  // Muse's own spelling: "$<session>:@<window>.%<pane>".
  readonly pane: string;
}

// One completed model's usage, as Muse records it (a model_completed
// event). The id is the log's own sequence number: the daemon's usage fold
// dedupes by response id, and the sequence is unique per completion.
export interface MuseUsageEntry {
  readonly id: string;
  readonly timestampMs: number;
  readonly inputTokens: number;
  readonly outputTokens: number;
  readonly cacheCreationTokens: number;
  readonly cacheReadTokens: number;
}

export interface MuseSessionState {
  readonly sessionId: string | undefined;
  readonly name: string | undefined;
  readonly workspaceRoot: string | undefined;
  readonly cwd: string | undefined;
  readonly model:
    | { readonly id: string; readonly displayName: string }
    | undefined;
  readonly pid: number | undefined;
  readonly pane: MusePaneFacts | undefined;
  // A run has started and not yet reached its terminal record.
  readonly busy: boolean;
  readonly usage: readonly MuseUsageEntry[];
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
  usage: [],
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
  const state: {
    -readonly [K in keyof MuseSessionState]: MuseSessionState[K];
  } = { ...EMPTY };
  const usage: MuseUsageEntry[] = [];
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
        state.pid = typeof inner.pid === "number" ? inner.pid : state.pid;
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
        // A run's own records: started opens it, terminal closes it, and a
        // completed model reports its usage.
        const event = record(payload.event);
        if (event?.kind === "model_completed") {
          const counts = record(event.usage);
          const sequence = envelope.sequence;
          if (counts !== undefined && typeof sequence === "number") {
            const count = (v: unknown): number =>
              typeof v === "number" && Number.isFinite(v) ? v : 0;
            usage.push({
              id: `muse-${sequence}`,
              // Muse stamps records in microseconds since the epoch.
              timestampMs: Math.floor(
                (typeof envelope.recorded_at === "number"
                  ? envelope.recorded_at
                  : 0) / 1000,
              ),
              inputTokens: count(counts.input_tokens),
              outputTokens: count(counts.output_tokens),
              cacheCreationTokens: count(counts.cache_write_tokens),
              cacheReadTokens: count(counts.cache_read_tokens),
            });
          }
        }
        if (payload.kind === "run") {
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
  state.usage = usage;
  return state;
}

// The transcript the daemon's folds read, translated from Muse's usage
// entries: one assistant line per completed model, in the shape Claude
// Code writes (src/utils/transcript-line.ts). Nothing else is claimed —
// no text, no cost: the folds read usage and time from these lines, and
// what Muse does not record does not appear.
export function translatedTranscript(state: MuseSessionState): string {
  return state.usage
    .map((entry) =>
      JSON.stringify({
        type: "assistant",
        timestamp: new Date(entry.timestampMs).toISOString(),
        message: {
          id: entry.id,
          ...(state.model !== undefined && { model: state.model.id }),
          usage: {
            input_tokens: entry.inputTokens,
            output_tokens: entry.outputTokens,
            cache_creation_input_tokens: entry.cacheCreationTokens,
            cache_read_input_tokens: entry.cacheReadTokens,
          },
        },
      }),
    )
    .join("\n");
}

// The tmux pane id inside Muse's "$<session>:@<window>.%<pane>" spelling.
export const musePaneId = (pane: string): string | undefined => {
  const at = pane.lastIndexOf(".");
  return at === -1 ? undefined : pane.slice(at + 1) || undefined;
};

// The TMUX environment value for a pane, from tmux's own answer to
// "#{pid}|#{session_id}" asked at the pane's socket: socket,pid,session —
// the spelling the client's tmux hint parses (src/tmux-hint.ts). Undefined
// when the answer names no server or no session.
export const tmuxEnvValue = (
  socketPath: string,
  answer: string,
): string | undefined => {
  const [pid, session] = answer.trim().split("|");
  const sessionNum = session?.replace(/^\$/, "");
  return pid !== undefined && sessionNum
    ? `${socketPath},${pid},${sessionNum}`
    : undefined;
};

// The delivery payload for a session, in the shape the statusline client
// speaks (src/utils/claude.ts) with the feeder's marker naming Muse, so the
// checkpoint chooses Muse's definition (src/agents/registry.ts). Null while the log has
// not yet said where the session works or what runs it: a sighting without
// a workspace or a model would draw a bar that lies.
export function hookOf(
  state: MuseSessionState,
  sessionId: string,
  // The feeder's translated transcript for this session, once it holds a
  // usage entry; "" while Muse has completed no model yet.
  transcriptPath = "",
): Record<string, unknown> | null {
  const cwd = state.cwd ?? state.workspaceRoot;
  if (cwd === undefined || state.model === undefined) return null;
  return {
    session_id: sessionId,
    transcript_path: transcriptPath,
    cwd,
    model: { id: state.model.id, display_name: state.model.displayName },
    workspace: {
      current_dir: cwd,
      project_dir: state.workspaceRoot ?? cwd,
    },
    ...(state.name !== undefined && { session_name: state.name }),
    [FEEDER_MARKER]: {
      name: MUSE_AGENT_ID,
      ...(state.pid !== undefined && { pid: state.pid }),
    },
  };
}
