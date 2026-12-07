// The attach launcher's mark on a session's environment, which says whether
// its Claude Code runs attached (launcherFollows,
// src/daemon/foundations/protocol.ts): read from the session's own
// environment, like every other fact about a session, never inferred by the
// host from who has connected to it.

import { ATTACHED_PID_VARIABLE } from "./attach-launcher.js";
import { positiveU32 } from "./utils/positive-u32.js";

// The pid the launcher set from inside the Claude Code it attached; absent
// when nothing set one, or set something no runtime reads as a pid.
export const detectAttachPid = (
  env: Readonly<Record<string, string | undefined>>,
): number | undefined => positiveU32(env[ATTACHED_PID_VARIABLE]);
