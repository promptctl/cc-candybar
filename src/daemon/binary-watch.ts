// --- binary self-restart ---
//
// When the running build changes or disappears, ask its owner to replace it.
// Cheap (one stat per target a minute); the timer is unref()'d so it never
// holds the process alive.

import type { DaemonLogger } from "../utils/logger";
import { ABSENT, failed, ok, type Outcome } from "../utils/outcome";
import type { Timekeeper } from "../time";

/** `fs.statSync`'s shape: the edge the watch reads the disk through. */
export type BundleStat = (path: string) => { readonly mtimeMs: number };

// [LAW:one-type-per-behavior] A target's stamp is the provider outcome over
// its mtime: `absent` is the file (or a directory above it) no longer
// existing — the bundle the daemon runs is no longer on disk; `failed` is
// every other stat failure (EACCES, EIO), which says nothing about the bundle.
export function mtimeOf(path: string, stat: BundleStat): Outcome<number> {
  try {
    return ok(stat(path).mtimeMs);
  } catch (e) {
    const code = (e as NodeJS.ErrnoException).code;
    return code === "ENOENT" || code === "ENOTDIR"
      ? ABSENT
      : failed((e as Error).message, "read");
  }
}

// [LAW:one-source-of-truth] Whether a target moved since it was first
// stamped: what the daemon and a shipped feeder both take as "the bundle
// changed". A stat that failed, then or now, says nothing about the bundle,
// so it moves nothing.
export function stampMoved(
  first: Outcome<number>,
  now: Outcome<number>,
): boolean {
  if (first.kind === "failed" || now.kind === "failed") return false;
  return first.kind === "ok" && now.kind === "ok"
    ? first.value !== now.value
    : first.kind !== now.kind;
}

export interface BinaryWatchOptions {
  // The daemon's clock.
  readonly clock: Pick<Timekeeper, "every">;
  readonly targets: readonly string[];
  readonly intervalMs: number;
  readonly stat: BundleStat;
  readonly exit: () => void;
  /** A failed replacement resumes watching the original stamps. */
  readonly replace?: () => Promise<void>;
  readonly log: DaemonLogger;
}

export interface BinaryWatch {
  arm(): void;
  close(): void;
}

export function makeBinaryWatch(opts: BinaryWatchOptions): BinaryWatch {
  const { targets, intervalMs, stat, exit, log, clock } = opts;
  // The stamps the daemon booted with, taken the same way every sample is.
  const boot = targets.map((path) => ({ path, stamp: mtimeOf(path, stat) }));
  // [LAW:types-are-the-program] A stat that failed at boot leaves nothing to
  // compare against: that target is reported once, when the watch arms, and
  // not watched. A stat failing later says nothing about the bundle either,
  // so it can neither match nor move the stamp.
  const watched = boot.filter(({ stamp }) => stamp.kind !== "failed");
  // What clears the sampling interval while it runs.
  let stopSampling: (() => void) | null = null;
  // Ended by the exit or the close: a check after either decides nothing.
  let ended = false;
  let replacing = false;
  const end = (): void => {
    ended = true;
    stopSampling?.();
  };
  const sample = (): void | Promise<void> => {
    if (ended || replacing) return;
    for (const { path, stamp } of watched) {
      const now = mtimeOf(path, stat);
      if (now.kind === "failed") {
        log("warn", `binary stat failed (${path}): ${now.reason}`);
        continue;
      }
      if (stampMoved(stamp, now)) {
        const what = `binary ${now.kind === "absent" ? "gone" : "changed"} (${path})`;
        if (opts.replace && now.kind === "ok") {
          log("info", `${what}, preparing replacement`);
          replacing = true;
          return opts.replace().then(end, (error: unknown) => {
            log(
              "warn",
              `upgrade failed, keeping this daemon: ${String(error)}`,
            );
            replacing = false;
          });
        }
        log("info", `${what}; shutting down`);
        end();
        exit();
        return;
      }
    }
  };
  return {
    arm() {
      for (const { path, stamp } of boot) {
        if (stamp.kind === "failed") {
          log(
            "warn",
            `binary stat failed at boot (${path}): ${stamp.reason}; not watched`,
          );
        }
      }
      // [LAW:no-silent-failure] A sample that throws reaches the clock, which
      // shows it on every bar, and the next sample runs on its period.
      stopSampling = clock.every("binary check", intervalMs, sample, {
        unref: true,
      });
    },
    close: end,
  };
}
