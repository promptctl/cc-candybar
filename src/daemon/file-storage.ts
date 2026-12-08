import {
  SESSION_STATE_FILE,
  SessionFile,
  sessionFileAtOnce,
  type SessionFileKind,
} from "./session-state-file";
import { HISTORY_FILE } from "./history-file";
import { EDIT_FILE, NAVIGATION_FILE } from "./open-state-files";
import type { SessionDirs } from "./session-dirs";
import { sessionConfigFiles } from "./session-configs";
import type { DaemonLogger } from "../utils/logger";
import type { Timekeeper } from "../time";
import type { SessionStorage } from "./session-stores";

// [LAW:one-source-of-truth] Where the sessions' stores are kept on disk:
// each session's files in that session's one directory, whichever renderer
// drew it, so a session is bounded and removed whole, and any renderer that
// takes it up reads what the last one wrote (docs/design/host-and-renderer.md).
// A process and a test's daemon build this one thing, so a click in a test
// waits in the debounce a real one does, and a close has the same write to
// land.
// [LAW:single-enforcer] `dirs` is the one holder of that root, which whoever
// else keeps files there shares, so the root has one bound.
export function fileStorage(
  log: DaemonLogger,
  clock: Pick<Timekeeper, "after" | "monotonic">,
  dirs: SessionDirs,
): SessionStorage {
  const behind = <V>(kind: SessionFileKind<V>) =>
    new SessionFile(kind.name, dirs.file(kind), clock, 500, log);
  return {
    removed: (listener) => dirs.evicted(listener),
    session: behind(SESSION_STATE_FILE),
    config: sessionConfigFiles(dirs),
    history: sessionFileAtOnce(HISTORY_FILE.name, dirs.file(HISTORY_FILE), log),
    navigation: behind(NAVIGATION_FILE),
    edit: sessionFileAtOnce(EDIT_FILE.name, dirs.file(EDIT_FILE), log),
  };
}
