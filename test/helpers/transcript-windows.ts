import { TranscriptWindows } from "../../src/utils/transcript-fs";
import { CLAUDE_TRANSCRIPT_FORMAT } from "../../src/utils/transcript-line";
import { inProcessParser } from "../../src/utils/transcript-parser";
import type { TranscriptRef } from "../../src/utils/transcript-types";

// Forward reads of a test's own, parsed in place: a fold's windows are shared
// only with the folds built over the same reads.
export function transcriptWindows(): TranscriptWindows {
  return new TranscriptWindows(inProcessParser());
}

// A Claude Code session's transcript at `path`, read in its dialect.
export function claudeTranscript(path: string): TranscriptRef {
  return { path, format: CLAUDE_TRANSCRIPT_FORMAT };
}
