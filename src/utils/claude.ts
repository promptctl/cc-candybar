import { existsSync } from "node:fs";
// [LAW:single-enforcer] readdir and the forward read come from the gated
// transcript-fs owner, not node:fs/promises — the in-flight-I/O bound lives at
// one seam.
import type { TranscriptFormat, TranscriptRef } from "./transcript-types";
import {
  readdir,
  type TranscriptWindows,
  type WholeLines,
} from "./transcript-fs";
import { join } from "node:path";
import { failed, ok, type Failed, type Ok, type Outcome } from "./outcome";
import type { DroppedLines, UnownedSidechain } from "./transcript-loss";
import type { ParsedEntry } from "./transcript-line";
import { droppedThrough, type FirstLine } from "./transcript-window";

export interface ClaudeHookData {
  // Claude Code names the hook; nothing here reads it.
  hook_event_name?: string;

  // Always present per Anthropic schema
  session_id: string;
  transcript_path: string;
  cwd: string;
  model: {
    id: string;
    display_name: string;
  };
  workspace: {
    current_dir: string;
    project_dir: string;
    // "Empty array if none have been added" — documented as always present,
    // but validateHookData admits its absence (a build that omits it still
    // renders) and checks its kind when present; composePayload's
    // workspace normalization reads absence as none added.
    added_dirs?: string[];
    // Absent when not inside a linked git worktree
    git_worktree?: string;
  };

  // Optional per Anthropic schema (listed under "Fields that may be absent")
  session_name?: string;
  version?: string;
  output_style?: {
    name: string;
  };
  // [LAW:one-source-of-truth] Each section the program reads is declared
  // once, below; each process reads it where it takes a request
  // (hook-sections.ts).
  cost?: HookCost | null;
  context_window?: HookContextWindow | null;
  exceeds_200k_tokens?: boolean;
  effort?: {
    level: string;
  };
  thinking?: {
    enabled: boolean;
  };
  rate_limits?: HookRateLimits | null;
  vim?: {
    mode: string;
  };
  agent?: {
    name: string;
  };
  worktree?: {
    name: string;
    path: string;
    branch?: string;
    original_cwd: string;
    original_branch?: string;
  };
}

// `cost`: what the session has cost, how long it has run and waited on the
// API, and the lines it changed.
export interface HookCost {
  readonly total_cost_usd: number;
  readonly total_duration_ms: number;
  readonly total_api_duration_ms: number;
  readonly total_lines_added: number;
  readonly total_lines_removed: number;
}

// `cost` without its dollars: what the session's metrics read of it.
export type HookCostMetrics = Omit<HookCost, "total_cost_usd">;

// The tokens of the window's last call.
export interface HookUsage {
  readonly input_tokens: number;
  readonly cache_creation_input_tokens: number;
  readonly cache_read_input_tokens: number;
}

// `context_window`. Its percentages are null until Claude Code has measured
// the window, and absent from a Claude Code before 2.1.6. `current_usage` is
// null before the session's first response and right after a /compact, and
// absent from a Claude Code before 2.0.70: two different answers to whether
// the session has answered.
export interface HookContextWindow {
  readonly context_window_size: number;
  readonly used_percentage?: number | null;
  readonly remaining_percentage?: number | null;
  readonly current_usage?: HookUsage | null;
}

// One rate-limit window: how much of it is used, and when it resets.
export interface HookRateWindow {
  readonly used_percentage: number;
  readonly resets_at: number;
}

// `rate_limits`. Not every API response carries them, so Claude Code sends
// the section, or either window, as null or leaves it out.
export interface HookRateLimits {
  readonly five_hour?: HookRateWindow | null;
  readonly seven_day?: HookRateWindow | null;
}

// [LAW:types-are-the-program] A render can omit the current directory. The
// host supplies it from the client's cwd before handing it to a renderer.
export type RenderHookData = Omit<ClaudeHookData, "workspace"> & {
  readonly workspace: Omit<ClaudeHookData["workspace"], "current_dir"> & {
    readonly current_dir?: string;
  };
};

// The directories a session's Claude Code keeps its transcripts under:
// the one its environment names (the `claudeConfigDir` hint), else the two
// default locations that exist.
//
// [LAW:single-enforcer] The directory comes from the session's reported
// environment (detectClaudeConfigDir, src/claude-settings.ts): this runs in
// the detached daemon, whose own CLAUDE_CONFIG_DIR answers for whichever
// session spawned it.
export function getClaudePaths(
  detected: string | undefined,
  homeDir: string,
): string[] {
  if (detected !== undefined) return [detected];
  return [join(homeDir, ".config", "claude"), join(homeDir, ".claude")].filter(
    (dir) => existsSync(dir),
  );
}

export async function findProjectPaths(
  claudePaths: readonly string[],
): Promise<string[]> {
  const projectPaths: string[] = [];

  for (const claudePath of claudePaths) {
    const projectsDir = join(claudePath, "projects");
    // [LAW:no-silent-failure] A directory with no `projects/` yet has no
    // projects; one that cannot be listed is the caller's failure, never an
    // empty tree.
    const entries = await unlessGone(
      readdir(projectsDir, { withFileTypes: true }),
    );
    for (const entry of entries ?? []) {
      if (entry.isDirectory()) projectPaths.push(join(projectsDir, entry.name));
    }
  }

  return projectPaths;
}

// A read of something that may have gone (or never been): `undefined` on
// ENOENT, the read's own throw otherwise.
export async function unlessGone<T>(read: Promise<T>): Promise<T | undefined> {
  try {
    return await read;
  } catch (e) {
    if ((e as NodeJS.ErrnoException).code === "ENOENT") return undefined;
    throw e;
  }
}

// The sidechains a session's usage folds, the long lines their first-line
// reads met, and each sidechain whose first line cannot say whose it is.
export interface AgentTranscripts {
  readonly paths: readonly string[];
  readonly longLines: readonly LongLine[];
  readonly unowned: readonly UnownedSidechain[];
}

export async function findAgentTranscripts(
  windows: TranscriptWindows,
  sessionId: string,
  projectPath: string,
  // The session's dialect, which its sidechains are written in too.
  format: TranscriptFormat,
  // [LAW:one-source-of-truth] Agent-file session identity is IMMUTABLE — a file
  // that belonged to this session never changes owner. Paths in `verified` skip
  // the first-line read, so an incremental refold (which passes its prior file
  // set) reads a first line only for NEWLY-appeared sidechains. The readdir
  // still runs (cheap).
  verified?: ReadonlySet<string>,
): Promise<Ok<AgentTranscripts> | Failed> {
  const paths: string[] = [];
  const unowned: UnownedSidechain[] = [];
  let longLines: readonly LongLine[] = [];

  const subagentsDir = join(projectPath, sessionId, "subagents");

  // [LAW:no-silent-failure] A session with no sidechains has no directory, so
  // none is no sidechains; one that cannot be listed fails the fold, as every
  // transcript the fold has to read and cannot does.
  let files: string[] | undefined;
  try {
    files = await unlessGone(readdir(subagentsDir));
  } catch (error) {
    return failed(
      `readdir ${subagentsDir}: ${error instanceof Error ? error.message : String(error)}`,
      "read",
    );
  }
  const agentFileNames = (files ?? []).filter(
    (f) => f.startsWith("agent-") && f.endsWith(".jsonl"),
  );

  for (const fileName of agentFileNames) {
    const filePath = join(subagentsDir, fileName);
    if (verified?.has(filePath)) {
      paths.push(filePath);
      continue;
    }
    // The first line only: the forward read from the file start, which the
    // sidechain's fold then folds from the same parse (a file with no
    // complete line yet is read again next time).
    const read = await windows.read(
      { path: filePath, format },
      undefined,
      undefined,
    );
    // [LAW:no-silent-failure] A sidechain gone since the listing is one the
    // listing would not have named; one that cannot be read fails the fold.
    if (read.kind === "absent") continue;
    if (read.kind === "failed") return read;
    longLines = longLinesWith(longLines, filePath, read.value);
    const owner = sidechainOwnerOf(read.value.firstLine, sessionId);
    switch (owner.kind) {
      case "this-session":
        paths.push(filePath);
        break;
      case "unknown":
        unowned.push({
          path: filePath,
          reason: owner.reason,
        });
        break;
      // [LAW:dataflow-not-control-flow] Another session's file is none of
      // this one's; one with no whole line yet is checked by the next fold.
      case "another-session":
      case "unwritten":
        break;
    }
  }

  return ok({ paths, longLines, unowned });
}

// [LAW:types-are-the-program] Whose a sidechain is, by its first line: this
// session's, another's, not yet known because no whole line is written, or
// unknown because the line cannot say (`reason` says what the line is).
type SidechainOwner =
  | { readonly kind: "this-session" }
  | { readonly kind: "another-session" }
  | { readonly kind: "unwritten" }
  | { readonly kind: "unknown"; readonly reason: string };

// [LAW:parse-dont-validate] `head` is the first line of a window read from the
// file's start.
function sidechainOwnerOf(head: FirstLine, sessionId: string): SidechainOwner {
  switch (head.kind) {
    case "none":
      return { kind: "unwritten" };
    case "blank":
      return { kind: "unknown", reason: "is blank" };
    case "unparsed":
      return { kind: "unknown", reason: head.reason };
    case "object":
      if (head.sessionId === null)
        return { kind: "unknown", reason: "names no session" };
      return head.sessionId === sessionId
        ? { kind: "this-session" }
        : { kind: "another-session" };
  }
}

// A byte cursor into an append-only transcript: the offset consumed through the
// last complete line, how many lines that is, the stamp observed at that read,
// and the inode. The store
// keys its per-file fold by this — `offset` bounds the next read to only what's
// new; `stamp` lets an unchanged file skip the read entirely; `ino` detects a
// rewrite (a rename-based /compact swaps the inode) so the fold resets instead
// of splicing new bytes onto a stale prefix.
export interface TranscriptCursor {
  readonly offset: number;
  readonly line: number;
  readonly stamp: string;
  readonly ino: number;
}

// A line longer than FOLD_WINDOW_BYTES that a read took whole: the one thing
// that can still make a read hold more than a window.
export interface LongLine {
  readonly path: string;
  readonly offset: number;
  readonly bytes: number;
}

function longLinesWith(
  longLines: readonly LongLine[],
  path: string,
  read: Pick<WholeLines, "longLine" | "start">,
): readonly LongLine[] {
  return read.longLine === 0
    ? longLines
    : [...longLines, { path, offset: read.start, bytes: read.longLine }];
}

// [LAW:nothing-unseen] The daemon.log line each long line earns, for the
// caller to write through its own sink.
// [LAW:effects-at-boundaries] Pure: the caller owns the log effect.
export function longLineLog(longLines: readonly LongLine[]): string[] {
  return longLines.map(
    (l) =>
      `transcript long line path=${JSON.stringify(l.path)} offset=${l.offset} bytes=${l.bytes}`,
  );
}

// A fold of one transcript as its consumer keeps it: the value, the cursor
// through the bytes that value has folded, and the lines among them it could
// not read. [LAW:one-source-of-truth] The one record every consumer stores,
// so a cursor, the fold it marks and what that fold is missing cannot be kept
// apart.
export interface Folded<S> {
  readonly cursor: TranscriptCursor;
  readonly value: S;
  readonly dropped: DroppedLines | null;
}

// [LAW:dataflow-not-control-flow][LAW:one-source-of-truth] Fold the entries
// appended to an append-only transcript since `prior` into `prior.value` (into
// `empty` when there is no prior), one window at a time: each window's
// entries are folded by `step` and dropped before the next is read, so a fold
// holds one window, never the file. A cold fold is the same path from offset
// 0; a warm one costs O(bytes appended). The folds of one file that start
// together share every window's read and parse (`windows`).
//
// The fold ends at the size the first window's stat saw — every later read
// is capped there — so a file growing faster than it is read cannot hold it
// here, and the cursor carries exactly the stamp of the bytes it folded; the
// rest is the next fold's. A partial trailing line waits for its newline.
//
// A window that reports `reset` (a /compact rewrite, a truncation) starts the
// fold over from `empty`, capped at its own stat. Absent and failed pass
// straight through.
export async function foldAppended<S>(
  windows: TranscriptWindows,
  transcript: TranscriptRef,
  prior: Folded<S> | undefined,
  empty: S,
  step: (state: S, entries: readonly ParsedEntry[]) => S | Promise<S>,
): Promise<Outcome<{ folded: Folded<S>; longLines: readonly LongLine[] }>> {
  let longLines: readonly LongLine[] = [];
  let folded = prior;
  let end: { size: number; stamp: string } | undefined;
  for (;;) {
    const read = await windows.read(
      transcript,
      folded === undefined
        ? undefined
        : { offset: folded.cursor.offset, ino: folded.cursor.ino },
      end,
    );
    if (read.kind !== "ok") return read;
    // Destructured, so the fold does not hold the entries across the next
    // window's I/O.
    const { entries, ...window } = read.value;
    // [LAW:one-source-of-truth] What this window folds onto: the fold so far,
    // or — on a first read, or a reset, which discards the fold whole in one
    // step — the file's start, as a first read folds it. The long lines read
    // for a discarded fold go with it.
    const from =
      window.reset || folded === undefined
        ? { line: 0, value: empty, dropped: null }
        : {
            line: folded.cursor.line,
            value: folded.value,
            dropped: folded.dropped,
          };
    longLines = longLinesWith(
      window.reset ? [] : longLines,
      transcript.path,
      window,
    );
    if (end === undefined || window.reset) {
      end = { size: window.size, stamp: window.stamp };
    }
    folded = {
      cursor: {
        offset: window.start + window.bytes,
        line: from.line + window.lines,
        stamp: end.stamp,
        ino: window.ino,
      },
      value: await step(from.value, entries),
      dropped: droppedThrough(from.dropped, from.line, window.dropped),
    };
    if (window.atEnd) return ok({ folded, longLines });
  }
}
