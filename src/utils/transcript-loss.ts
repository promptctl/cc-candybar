// [LAW:one-way-deps] What a session's transcripts give its folds less of, in
// a module that imports nothing: the line reading produces these and the
// usage store logs them, and the store sits above the line reading, so the
// vocabulary both share sits below them both.

// [LAW:types-are-the-program] What a fold could not read of one file: how
// many lines it dropped, and which is the first of them and why (`reason`
// says what that line is: "is not JSON (…)").
export interface DroppedLines {
  readonly lines: number;
  readonly firstLine: number;
  readonly reason: string;
}

// A sidechain whose first line cannot say whose it is (`reason` says what
// that line is), which the session's usage leaves out.
export interface UnownedSidechain {
  readonly path: string;
  readonly reason: string;
}

// Dropped lines of the file at `path` in words, as the daemon's log records
// them.
export function droppedLinesText(path: string, dropped: DroppedLines): string {
  return dropped.lines === 1
    ? `${path}: line ${dropped.firstLine} ${dropped.reason}; the line is excluded from the session usage calculation`
    : `${path}: ${dropped.lines} lines could not be read and are excluded from the session usage calculation; the first unreadable line is line ${dropped.firstLine}: ${dropped.reason}`;
}

// Responses whose model no price table names (null: the responses name no
// model), in words, as the daemon's log records them.
export function unpricedResponsesText(
  path: string,
  model: string | null,
  responses: number,
): string {
  const named = model === null ? "naming no model" : `of ${model}`;
  return responses === 1
    ? `${path}: 1 response ${named} has no configured price; the response is excluded from the session cost calculation`
    : `${path}: ${responses} responses ${named} have no configured price; the responses are excluded from the session cost calculation`;
}

// An unowned sidechain in words, as the daemon's log records it.
export function unownedSidechainText(sidechain: UnownedSidechain): string {
  return `${sidechain.path}: its first line ${sidechain.reason}; the owning session cannot be determined, so the sidechain is excluded from the session usage calculation`;
}
