import type { ProfilePaths } from "./paths";
import {
  SESSION_STATE_FILE,
  SessionFile,
  sessionFileAtOnce,
} from "./session-state-file";
import { HISTORY_FILE } from "./history-file";
import { SessionDirs } from "./session-dirs";
import { sessionConfigFiles } from "./session-configs";
import type { DaemonLogger } from "../utils/logger";
import type { Timekeeper } from "../time";
import type { ProfileStorage } from "./held-stores";

// [LAW:one-source-of-truth] Where a profile's stores are kept on disk: each
// session's in its own directory under the profile's root. A process and a
// test's daemon build this one thing, so a click in a test waits in the
// debounce a real one does, and a close has the same write to land.
export function fileStorage(
  paths: ProfilePaths,
  log: DaemonLogger,
  clock: Pick<Timekeeper, "after" | "monotonic" | "now">,
  dirs: SessionDirs = new SessionDirs(paths.sessions, clock, log),
): ProfileStorage {
  return {
    session: new SessionFile(
      SESSION_STATE_FILE.name,
      dirs.file(SESSION_STATE_FILE, paths.formerSessionState),
      clock,
      500,
      log,
    ),
    config: sessionConfigFiles(dirs, log),
    history: sessionFileAtOnce(
      HISTORY_FILE.name,
      dirs.file(HISTORY_FILE, paths.formerSettingsHistory),
      log,
    ),
  };
}
