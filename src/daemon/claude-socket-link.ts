// [LAW:single-enforcer] The one writer of the link a Claude Code session's
// cc-candybar plugin reaches this daemon by: `$HOME/.cc-candybar/socket`,
// pointing at the default socket, which the plugin's hooks module cannot name
// because it cannot learn its UID (plugin/hooks/observation.ts).
// The HOME is the session's own, as its client reported it, never the
// daemon's: the daemon's environment is whichever shell spawned it.

import fs from "node:fs";
import path from "node:path";

import { SOCKET_LINK_UNDER_HOME } from "../../plugin/hooks/observation.js";
import type { Environment } from "./foundations/session-env.js";
import type { DaemonLogger } from "../utils/logger.js";

// A unix socket path is cut at 104 bytes on macOS (108 on Linux), the link's
// own path included, since the client connects through it.
const MAX_SOCKET_PATH = 103;

export interface SocketLink {
  // A session reported `env`: its plugin can reach this daemon once the link
  // under its HOME points here.
  readonly place: (env: Environment) => void;
}

// [LAW:dataflow-not-control-flow] A daemon on an override socket places no
// link: every session it serves names that socket, and the plugin reads it
// from the same variable.
export const NO_SOCKET_LINK: SocketLink = { place: () => {} };

export function socketLink(socket: string, log: DaemonLogger): SocketLink {
  // Placed once per HOME per daemon life: the link outlives the daemon, and
  // the socket it points at is the same for every daemon of this user. A HOME
  // joins only once its link is right, so a placement that failed is tried
  // again by the HOME's next request, at the cost of one readlink.
  const placed = new Set<string>();
  // [LAW:no-silent-failure] Each HOME's last failure, said once, so a
  // placement that keeps failing is in the log without a line every tick.
  const failed = new Map<string, string>();
  const warn = (home: string, message: string): void => {
    if (failed.get(home) === message) return;
    failed.set(home, message);
    log("warn", message);
  };
  return {
    place(env) {
      const home = env.HOME;
      if (env.CC_CANDYBAR_SOCKET || !home || !path.isAbsolute(home)) return;
      if (placed.has(home)) return;
      const link = path.join(home, SOCKET_LINK_UNDER_HOME);
      if (Buffer.byteLength(link) > MAX_SOCKET_PATH)
        return warn(
          home,
          `claude socket link ${JSON.stringify(link)} is past ${MAX_SOCKET_PATH} bytes, so the cc-candybar plugin cannot connect through it`,
        );
      try {
        if (readLink(link) !== socket) {
          fs.mkdirSync(path.dirname(link), { recursive: true });
          // Replaced whole by a rename, so a plugin never meets a missing link.
          const next = `${link}.${process.pid}.tmp`;
          fs.rmSync(next, { force: true });
          fs.symlinkSync(socket, next);
          try {
            fs.renameSync(next, link);
          } catch (e) {
            fs.rmSync(next, { force: true });
            throw e;
          }
          log("info", `claude socket link ${link} -> ${socket}`);
        }
        placed.add(home);
        failed.delete(home);
      } catch (e) {
        warn(
          home,
          `claude socket link ${link} not placed: ${(e as Error).message}`,
        );
      }
    },
  };
}

function readLink(link: string): string | null {
  try {
    return fs.readlinkSync(link);
  } catch (e) {
    if ((e as NodeJS.ErrnoException).code === "ENOENT") return null;
    throw e;
  }
}
