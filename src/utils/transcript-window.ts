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

// The lines of one window the folds cannot read: how many, and the first of
// them by its index in the window (0 is the window's first line) and why.
export interface WindowDrops {
  readonly lines: number;
  readonly firstIndex: number;
  readonly reason: string;
}

// [LAW:types-are-the-program] What a window's first line says of whose file
// it is: no whole line yet, a blank line, a line that is no JSON object (and
// why), or an object naming its session, or none.
export type LineHead =
  | { readonly kind: "none" }
  | { readonly kind: "blank" }
  | { readonly kind: "unparsed"; readonly reason: string }
  | { readonly kind: "object"; readonly sessionId: string | null };

// A window's lines as the folds read them: its entries, how many whole lines
// it held, the lines among them the folds cannot read, and its first line's
// head. Structured-cloneable, so it crosses from the worker as it is.
export interface ParsedLines {
  readonly entries: readonly ParsedEntry[];
  readonly lines: number;
  readonly dropped: WindowDrops | null;
  readonly head: LineHead;
}

// [LAW:one-source-of-truth] Decoded as the host's `Buffer#toString("utf8")`
// decodes: a byte-order mark is kept as a character, and a malformed sequence
// becomes U+FFFD.
const UTF8 = new TextDecoder("utf-8", { ignoreBOM: true });

const NO_HEAD: LineHead = { kind: "none" };

function headOf(read: JsonLine): LineHead {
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
// is parsed here, once, whichever fold asked for it. `bytes` is whole lines,
// each ending in a newline.
export function parseLines(bytes: Uint8Array): ParsedLines {
  const entries: ParsedEntry[] = [];
  // Whole lines end in a newline, so the last piece is the empty rest.
  const pieces = UTF8.decode(bytes).split("\n");
  const lines = pieces.length - 1;
  // The first line the folds cannot read, and how many they cannot.
  let first: { readonly index: number; readonly reason: string } | null = null;
  let droppedLines = 0;
  let head = NO_HEAD;
  for (let index = 0; index < lines; index++) {
    const json = jsonLine(pieces[index] as string);
    if (index === 0) head = headOf(json);
    const read = lineReadOf(json);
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
  return { entries, lines, dropped, head };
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

// The parse worker's wire: a window's bytes in, its parse or the parse's throw
// out, matched by `id`.
export interface ParseRequest {
  readonly id: number;
  readonly bytes: Uint8Array;
}

export type ParseReply = { readonly id: number } & (
  | { readonly kind: "parsed"; readonly parsed: ParsedLines }
  | { readonly kind: "threw"; readonly reason: string }
);
