import type { ProfilePaths } from "./paths";
import {
  SESSION_STATE_FILE,
  SessionFile,
  sessionFileAtOnce,
  type SessionFileKind,
} from "./session-state-file";
import { HISTORY_FILE } from "./history-file";
import type { SessionDirs } from "./session-dirs";
import { sessionConfigFiles } from "./session-configs";
import type { DaemonLogger } from "../utils/logger";
import type { Timekeeper } from "../time";
import type { ProfileStorage } from "./held-stores";

// [LAW:one-source-of-truth] Where a profile's stores are kept on disk: each
// session's in its own directory under the profile's root. A process and a
// test's daemon build this one thing, so a click in a test waits in the
// debounce a real one does, and a close has the same write to land.
// [LAW:single-enforcer] `dirs` is the one holder of that root, which whoever
// else keeps files there shares, so the root has one bound.
export function fileStorage(
  paths: ProfilePaths,
  log: DaemonLogger,
  clock: Pick<Timekeeper, "after" | "monotonic">,
  dirs: SessionDirs,
): ProfileStorage {
  const own = <V>(kind: SessionFileKind<V>): SessionFileKind<V> => ({
    ...kind,
    file: `${paths.filePrefix}${kind.file}`,
  });
  return {
    removed: (listener) => dirs.evicted(listener),
    heard: (session) => dirs.heard(session),
    session: new SessionFile(
      SESSION_STATE_FILE.name,
      dirs.file(own(SESSION_STATE_FILE), paths.formerSessionState),
      clock,
      500,
      log,
    ),
    config: sessionConfigFiles(dirs, log),
    history: sessionFileAtOnce(
      HISTORY_FILE.name,
      dirs.file(own(HISTORY_FILE), paths.formerSettingsHistory),
      log,
    ),
  };
}
