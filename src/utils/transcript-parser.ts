// [LAW:effects-at-boundaries] Where a window's bytes become its parsed lines:
// a port, so the daemon's process parses off its own event loop (the parse
// worker) while a daemon built in a test or the browser parses in place, with
// the same parse.

import { failed, ok, type Failed, type Ok } from "./outcome";
import type { DaemonLogger } from "./logger";
import { parseLines, type ParsedLines } from "./transcript-window";

export interface TranscriptParser {
  // The bytes are the parser's from the call on: a worker takes them by
  // transfer, so the caller hands over a copy it keeps no view of.
  parse(bytes: Uint8Array): Promise<Ok<ParsedLines> | Failed>;
  close(): Promise<void>;
}

// [LAW:one-type-per-behavior] Built by the daemon over its log, as the
// composition root picks it.
export type TranscriptParserPort = (own: {
  readonly log: DaemonLogger;
}) => TranscriptParser;

// [LAW:one-source-of-truth] A parse that throws is the daemon's own defect,
// failed as the fold's parse, in place as in the worker.
export function parseFailure(thrown: unknown): Failed {
  return failed(
    `transcript parse threw: ${thrown instanceof Error ? thrown.message : String(thrown)}`,
    "parse",
  );
}

export function inProcessParser(): TranscriptParser {
  return {
    parse: (bytes) => {
      try {
        return Promise.resolve(ok(parseLines(bytes)));
      } catch (thrown) {
        return Promise.resolve(parseFailure(thrown));
      }
    },
    close: () => Promise.resolve(),
  };
}
