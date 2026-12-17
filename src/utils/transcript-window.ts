// One window of a transcript's whole lines, parsed: what every fold of that
// window reads. Pure, and free of filesystem imports, because the parse worker
// runs it: the host reads the bytes, and the worker decodes and parses them.

import type { DroppedLines } from "./transcript-loss";
import {
  jsonLine,
  lineReadOf,
  type JsonLine,
  type ParsedEntry,
} from "./transcript-line";
import type { TranscriptFormat } from "./transcript-types";

// The lines of one window the folds cannot read: how many, and the first of
// them by its index in the window (0 is the window's first line) and why.
export interface WindowDrops {
  readonly lines: number;
  readonly firstIndex: number;
  readonly reason: string;
}

// [LAW:types-are-the-program] What a window's first line is: none (no whole
// line), a blank line, a line that is no JSON object (and why), or an object
// naming its session, or none. Of a window read from the file's start, it is
// the line that says whose file it is.
export type FirstLine =
  | { readonly kind: "none" }
  | { readonly kind: "blank" }
  | { readonly kind: "unparsed"; readonly reason: string }
  | { readonly kind: "object"; readonly sessionId: string | null };

// A window's lines as the folds read them: its entries, how many whole lines
// it held, the lines among them the folds cannot read, and its first line.
// Structured-cloneable, so it crosses from the worker as it is.
export interface ParsedLines {
  readonly entries: readonly ParsedEntry[];
  readonly lines: number;
  readonly dropped: WindowDrops | null;
  readonly firstLine: FirstLine;
}

// [LAW:one-source-of-truth] Decoded as the host's `Buffer#toString("utf8")`
// decodes: a byte-order mark is kept as a character, and a malformed sequence
// becomes U+FFFD.
const UTF8 = new TextDecoder("utf-8", { ignoreBOM: true });

const NO_LINE: FirstLine = { kind: "none" };

function firstLineOf(read: JsonLine): FirstLine {
  switch (read.kind) {
    case "blank":
      return { kind: "blank" };
    case "unparsed":
      return { kind: "unparsed", reason: read.reason };
    case "object": {
      const owner = read.value.sessionId;
      return {
        kind: "object",
        sessionId: typeof owner === "string" ? owner : null,
      };
    }
  }
}

// [LAW:one-source-of-truth] The one line→entry loop: every window a fold reads
// is parsed here, in its transcript's dialect. `bytes` is whole lines, each
// ending in a newline.
export function parseLines(
  bytes: Uint8Array,
  format: TranscriptFormat,
): ParsedLines {
  const entries: ParsedEntry[] = [];
  const pieces = UTF8.decode(bytes).split("\n");
  // Whole lines end in a newline, so the last piece is the empty rest.
  pieces.pop();
  // The first line the folds cannot read, and how many they cannot.
  let first: { readonly index: number; readonly reason: string } | null = null;
  let droppedLines = 0;
  let firstLine = NO_LINE;
  for (const [index, piece] of pieces.entries()) {
    const json = jsonLine(piece);
    if (index === 0) firstLine = firstLineOf(json);
    const read = lineReadOf(json, format);
    switch (read.kind) {
      case "entry":
        entries.push(read.entry);
        break;
      case "dropped":
        first ??= { index, reason: read.reason };
        droppedLines++;
        break;
      case "none":
        break;
    }
  }
  const dropped: WindowDrops | null =
    first === null
      ? null
      : { lines: droppedLines, firstIndex: first.index, reason: first.reason };
  return { entries, lines: pieces.length, dropped, firstLine };
}

// A fold's dropped lines once a window is read: the fold's own so far, with
// the window's counted in. The window's first line is line `after + 1` of its
// file, and the first drop the fold met keeps its place and reason.
export function droppedThrough(
  prior: DroppedLines | null,
  after: number,
  window: WindowDrops | null,
): DroppedLines | null {
  if (window === null) return prior;
  return prior === null
    ? {
        lines: window.lines,
        firstLine: after + window.firstIndex + 1,
        reason: window.reason,
      }
    : { ...prior, lines: prior.lines + window.lines };
}

// The parse worker's wire: a window's bytes in, its parse out, matched by
// `id`.
export interface ParseRequest {
  readonly id: number;
  readonly bytes: ArrayBuffer;
  // The transcript dialect's id (TranscriptFormat.id).
  readonly format: string;
}

export interface ParseReply {
  readonly id: number;
  readonly parsed: ParsedLines;
}
