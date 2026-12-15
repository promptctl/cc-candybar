import { warnOnStderr } from "../../src/proc/launch";
import { UNMETERED } from "../../src/proc/stats-handle";

// What a process main gives its launcher besides its environment and signal:
// its launches are counted nowhere and its warnings go to its stderr.
export const PROCESS_MAIN = {
  stats: UNMETERED,
  observeWarnings: warnOnStderr,
} as const;
