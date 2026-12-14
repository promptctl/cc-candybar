// [LAW:one-source-of-truth] The transcript dialects of the registered agents,
// by id: where the parse worker, handed a window and its dialect's id, finds
// the dialect to read it in. The worker bundle embeds this graph, so it holds
// the dialects and nothing else of the agents.

import { CLAUDE_TRANSCRIPT_FORMAT } from "../utils/transcript-line.js";
import type { TranscriptFormat } from "../utils/transcript-types.js";
import { ANTIGRAVITY_TRANSCRIPT_FORMAT } from "./antigravity-transcript.js";

const BY_ID: ReadonlyMap<string, TranscriptFormat> = new Map(
  [CLAUDE_TRANSCRIPT_FORMAT, ANTIGRAVITY_TRANSCRIPT_FORMAT].map((format) => [
    format.id,
    format,
  ]),
);

// [LAW:no-silent-failure] An id names a dialect an agent definition holds; one
// that names none is the daemon's own defect, thrown where it is met.
export function transcriptFormatOf(id: string): TranscriptFormat {
  const format = BY_ID.get(id);
  if (format === undefined)
    throw new Error(`no transcript dialect is named ${JSON.stringify(id)}`);
  return format;
}
