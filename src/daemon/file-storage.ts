import { MAIN_RENDERER, type RendererName } from "./foundations/renderer-name";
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

// [LAW:one-source-of-truth] Where a renderer's stores are kept on disk: a
// function of its name alone (docs/design/host-and-renderer.md, ADR-6). Every
// renderer's files for a session are in that session's one directory, so a
// session is bounded and removed whole whichever renderers drew it. A process
// and a test's daemon build this one thing, so a click in a test waits in the
// debounce a real one does, and a close has the same write to land.
// [LAW:single-enforcer] `dirs` is the one holder of that root, which whoever
// else keeps files there shares, so the root has one bound.
export function fileStorage(
  name: RendererName,
  log: DaemonLogger,
  clock: Pick<Timekeeper, "after" | "monotonic">,
  dirs: SessionDirs,
): ProfileStorage {
  // A pick is the renderer's that wrote it, so each renderer but the main one
  // names its picks and history with its own name before the store's. A name
  // holds no dot, so no renderer's files are another's. A session's config layer is the
  // session's, one file for every renderer.
  const prefix = name === MAIN_RENDERER ? "" : `${name}.`;
  const own = <V>(kind: SessionFileKind<V>): SessionFileKind<V> => ({
    ...kind,
    file: `${prefix}${kind.file}`,
  });
  return {
    removed: (listener) => dirs.evicted(listener),
    session: new SessionFile(
      SESSION_STATE_FILE.name,
      dirs.file(own(SESSION_STATE_FILE)),
      clock,
      500,
      log,
    ),
    config: sessionConfigFiles(dirs, log),
    history: sessionFileAtOnce(
      HISTORY_FILE.name,
      dirs.file(own(HISTORY_FILE)),
      log,
    ),
  };
}
