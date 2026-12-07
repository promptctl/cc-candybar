// The attach launcher's mark on a session's environment, which says whether
// its Claude Code runs under the launcher (launcherFollows,
// src/daemon/foundations/protocol.ts): read from the session's own
// environment, like every other fact about a session, never inferred by the
// host from who has connected to it.

import { ATTACH_PID_VARIABLE } from "./attach-launcher.js";

// The pid the preload stamped into the session's environment; absent when
// nothing did. The preload is its one writer, and writes a decimal pid.
export function detectAttachPid(
  env: Readonly<Record<string, string | undefined>>,
): number | undefined {
  const marker = env[ATTACH_PID_VARIABLE];
  return marker === undefined ? undefined : Number(marker);
}
