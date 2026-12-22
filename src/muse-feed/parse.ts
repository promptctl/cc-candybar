// What a Muse session's log says of the session, parsed from its records.
// Pure: the feeder (index.ts) owns the file reads and the deliveries; this
// owns only what the records mean.
//
// Record shapes are Muse's own (verified against live logs under
// ~/.local/share/muse/sessions/): every line is an envelope whose
// `payload_type` names the record and whose `payload` carries it.

import { FEEDER_MARKER, MUSE_AGENT_ID } from "../agents/muse.js";
import { sanitizePid } from "../daemon/foundations/protocol.js";
import {
  MALFORMED_USAGE,
  modelOf,
  NO_USAGE,
  tokenCountsOf,
  type UsageCounts,
} from "../utils/transcript-types.js";

export interface MusePaneFacts {
  readonly socketPath: string;
  // Muse's own spelling: "$<session>:@<window>.%<pane>".
  readonly pane: string;
}

// One completed model's usage, as Muse records it (a model_completed
// event), split as Claude Code's transcripts split a prompt: its input is
// the prompt tokens no cache read or wrote. The id is the log's own sequence
// number: the daemon's usage fold dedupes by response id, and the sequence
// is unique per completion. The model is the one in effect when the model
// completed, which prices it.
export interface MuseUsageEntry {
  readonly id: string;
  readonly timestampMs: number;
  readonly model: string | undefined;
  readonly usage: UsageCounts;
}

// [LAW:types-are-the-program] The process a session's log names: its pid and
// the moment the record naming it was written. That process wrote the
// record, so it began before that moment, and a process holding the pid that
// began after it is another one. Or why the naming record cannot be read.
export type MuseProcess =
  | {
      readonly kind: "named";
      readonly pid: number;
      readonly namedAtMs: number;
    }
  | { readonly kind: "unread"; readonly reason: string };

export interface MuseSessionState {
  readonly sessionId: string | undefined;
  readonly name: string | undefined;
  readonly workspaceRoot: string | undefined;
  readonly cwd: string | undefined;
  readonly model:
    | { readonly id: string; readonly displayName: string }
    | undefined;
  readonly process: MuseProcess | undefined;
  readonly pane: MusePaneFacts | undefined;
  // A run has started and not yet reached its terminal record.
  readonly busy: boolean;
  // The session has ended under a process that runs on: `/new` and its
  // kin end one session and open another in the same Muse, which keeps
  // the ended session's log naming its pid. A resume opens it again.
  readonly ended: boolean;
  readonly usage: readonly MuseUsageEntry[];
  // Why each completed model whose usage could not be read was left out of
  // `usage`, in the order the log wrote them.
  readonly unreadUsage: readonly string[];
}

const EMPTY: MuseSessionState = {
  sessionId: undefined,
  name: undefined,
  workspaceRoot: undefined,
  cwd: undefined,
  model: undefined,
  process: undefined,
  pane: undefined,
  busy: false,
  ended: false,
  usage: [],
  unreadUsage: [],
};

type Record_ = Readonly<Record<string, unknown>>;

const record = (value: unknown): Record_ | undefined =>
  typeof value === "object" && value !== null && !Array.isArray(value)
    ? (value as Record_)
    : undefined;

const text = (value: unknown): string | undefined =>
  typeof value === "string" && value !== "" ? value : undefined;

// The model a Muse record names, by its id and the label Muse shows for it.
const museModelOf = (facts: Record_ | undefined): MuseSessionState["model"] => {
  const id = modelOf(facts?.model_id);
  return id === null
    ? undefined
    : { id, displayName: text(facts?.display_label) ?? id };
};

// Muse's spelling of each count Claude Code's transcripts write.
const MUSE_COUNTS: { readonly [Count in keyof UsageCounts]: string } = {
  input_tokens: "input_tokens",
  output_tokens: "output_tokens",
  cache_creation_input_tokens: "cache_write_tokens",
  cache_read_input_tokens: "cache_read_tokens",
};

// The latest moment a Date can hold, in milliseconds either side of the epoch.
const LAST_DATE_MS = 8.64e15;

// [LAW:single-enforcer] When Muse wrote a record, in milliseconds since the
// epoch: Muse stamps records in microseconds. Null for a stamp that is no
// moment a Date can hold.
function recordedAtMs(envelope: Record_): number | null {
  const ms =
    typeof envelope.recorded_at === "number"
      ? Math.floor(envelope.recorded_at / 1000)
      : NaN;
  return Math.abs(ms) <= LAST_DATE_MS ? ms : null;
}

// [LAW:parse-dont-validate] A model completion, whole: its usage, read by
// the one reading of token counts every dialect shares and split as Claude
// Code splits a prompt (Muse counts the whole prompt as its input, the cached
// part included, where Claude Code counts only what no cache served), when
// it was recorded, and the model in effect. Or why it cannot be read: no
// sequence to name it by, no moment, no counts, a count that is no number,
// or cache counts above the input that holds them, which says Muse counted
// this input another way.
function completionOf(
  envelope: Record_,
  event: Record_,
  model: string | undefined,
): MuseUsageEntry | { readonly unread: string } {
  const sequence = envelope.sequence;
  if (typeof sequence !== "number")
    return { unread: "a model completion has no sequence" };
  const unread = (why: string) => ({
    unread: `model completion ${sequence} ${why}`,
  });
  const timestampMs = recordedAtMs(envelope);
  if (timestampMs === null)
    return unread(
      `has no time it was recorded: ${JSON.stringify(envelope.recorded_at)}`,
    );
  const counts = record(event.usage);
  const read =
    counts === undefined
      ? NO_USAGE
      : tokenCountsOf((count) => counts[MUSE_COUNTS[count]]);
  if (read === MALFORMED_USAGE)
    return unread("has usage whose counts are not numbers");
  if (!read.stated) return unread("states no usage");
  const cached =
    read.cache_creation_input_tokens + read.cache_read_input_tokens;
  if (read.input_tokens < cached)
    return unread(
      `counts ${read.input_tokens} input tokens, fewer than the ${cached} its cache read and wrote`,
    );
  return {
    id: `muse-${sequence}`,
    timestampMs,
    model,
    usage: {
      input_tokens: read.input_tokens - cached,
      output_tokens: read.output_tokens,
      cache_creation_input_tokens: read.cache_creation_input_tokens,
      cache_read_input_tokens: read.cache_read_input_tokens,
    },
  };
}

// The process a route_facts record names, or null for one naming no valid
// pid, which leaves the last valid naming standing.
function namedProcess(envelope: Record_, inner: Record_): MuseProcess | null {
  const pid = sanitizePid(inner.pid);
  if (pid === undefined) return null;
  const namedAtMs = recordedAtMs(envelope);
  return namedAtMs === null
    ? {
        kind: "unread",
        reason: `the record naming its process ${pid} has no time it was recorded: ${JSON.stringify(envelope.recorded_at)}`,
      }
    : { kind: "named", pid, namedAtMs };
}

// [LAW:dataflow-not-control-flow] One fold over the log's lines: each record
// kind updates the state it names, in the order the log wrote them.
export function parseMuseSession(lines: Iterable<string>): MuseSessionState {
  const state: {
    -readonly [K in keyof MuseSessionState]: MuseSessionState[K];
  } = { ...EMPTY };
  const usage: MuseUsageEntry[] = [];
  const unreadUsage: string[] = [];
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
      // The model a session runs: named in its metadata once Muse knows it
      // (Muse writes the metadata again after a login), changed by a
      // reconfigure, and configured by a run in Muse builds before 1.5.
      case "runtime.session.metadata": {
        state.workspaceRoot = text(inner.workspace_root) ?? state.workspaceRoot;
        state.model = museModelOf(inner) ?? state.model;
        break;
      }
      case "runtime.model_reconfigure.completed": {
        state.model = museModelOf(record(inner.effective)) ?? state.model;
        break;
      }
      case "run.model.configured": {
        state.model = museModelOf(inner) ?? state.model;
        break;
      }
      case "runtime.session.route_facts": {
        state.cwd = text(inner.cwd) ?? state.cwd;
        state.process = namedProcess(envelope, inner) ?? state.process;
        const socketPath = text(inner.tmux_socket_path);
        const pane = text(inner.tmux_pane);
        if (socketPath !== undefined && pane !== undefined)
          state.pane = { socketPath, pane };
        break;
      }
      case "session.opened.observed": {
        state.sessionId = text(inner.session_id) ?? state.sessionId;
        state.workspaceRoot = text(inner.workspace_root) ?? state.workspaceRoot;
        state.ended = false;
        break;
      }
      case "session.started": {
        state.ended = false;
        break;
      }
      case "session.end": {
        state.ended = true;
        break;
      }
      case "session.name.changed": {
        state.name = text(payload.new_name) ?? state.name;
        state.sessionId = text(payload.session_id) ?? state.sessionId;
        break;
      }
      default: {
        // A run's own records: started opens it, terminal closes it, and a
        // completed model reports its usage.
        const event = record(payload.event);
        if (event?.kind === "model_completed") {
          const read = completionOf(envelope, event, state.model?.id);
          if ("unread" in read) unreadUsage.push(read.unread);
          else usage.push(read);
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
  state.unreadUsage = unreadUsage;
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
          ...(entry.model !== undefined && { model: entry.model }),
          usage: entry.usage,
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

// [LAW:types-are-the-program] A delivery's payload, in the shape the
// statusline client speaks (src/utils/claude.ts) with the feeder's marker
// naming Muse, so the checkpoint chooses Muse's definition
// (src/agents/registry.ts). Its `cwd` is the directory the session works in,
// which the client that delivers it runs in too.
export interface MuseHook {
  readonly session_id: string;
  readonly transcript_path: string;
  readonly cwd: string;
  readonly model: { readonly id: string; readonly display_name: string };
  readonly workspace: {
    readonly current_dir: string;
    readonly project_dir: string;
  };
  readonly session_name?: string;
  readonly [FEEDER_MARKER]: { readonly name: string; readonly pid?: number };
}

// The delivery payload for a session. Null while the log has not yet said
// where the session works or what runs it: a sighting without a workspace or
// a model would draw a bar that lies.
export function hookOf(
  state: MuseSessionState,
  sessionId: string,
  // The feeder's translated transcript for this session, once it holds a
  // usage entry; "" while Muse has completed no model yet.
  transcriptPath = "",
): MuseHook | null {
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
      ...(state.process?.kind === "named" && { pid: state.process.pid }),
    },
  };
}
