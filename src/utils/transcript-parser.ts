// [LAW:effects-at-boundaries] Where a window's bytes become its parsed lines:
// a port, so the daemon's process parses off its own event loop (the parse
// worker) while a daemon built in a test or the browser parses in place, with
// the same parse.

import { failed, ok, type Failed, type Ok } from "./outcome";
import type { DaemonLogger } from "./logger";
import { parseLines, type ParsedLines } from "./transcript-window";
import type { TranscriptFormat } from "./transcript-types";

export interface TranscriptParser {
  // The buffer is the parser's from the call on: a worker keeps it until its
  // parse is answered, so the caller hands over a buffer of its own.
  parse(
    bytes: ArrayBuffer,
    format: TranscriptFormat,
  ): Promise<Ok<ParsedLines> | Failed>;
  close(): Promise<void>;
}

// [LAW:one-type-per-behavior] Built by the daemon over its log, as the
// composition root picks it.
export type TranscriptParserPort = (own: {
  readonly log: DaemonLogger;
}) => TranscriptParser;

export function inProcessParser(): TranscriptParser {
  return {
    parse: (bytes, format) => {
      // [LAW:no-silent-failure] A parse that throws is the daemon's own
      // defect, failed as the fold's parse, as a worker that dies fails it.
      try {
        return Promise.resolve(ok(parseLines(new Uint8Array(bytes), format)));
      } catch (thrown) {
        return Promise.resolve(
          failed(
            `transcript parse threw: ${thrown instanceof Error ? thrown.message : String(thrown)}`,
            "parse",
          ),
        );
      }
    },
    close: () => Promise.resolve(),
  };
}
