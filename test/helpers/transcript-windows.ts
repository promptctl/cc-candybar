import { TranscriptWindows } from "../../src/utils/transcript-fs";
import { inProcessParser } from "../../src/utils/transcript-parser";

// Forward reads of a test's own, parsed in place: a fold's windows are shared
// only with the folds built over the same reads.
export function transcriptWindows(): TranscriptWindows {
  return new TranscriptWindows(inProcessParser());
}
