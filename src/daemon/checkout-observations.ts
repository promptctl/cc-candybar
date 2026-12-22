import type { Timekeeper } from "../time.js";
import {
  checkoutFiles,
  readCheckoutLocation,
  checkoutOf,
  worktreeLink,
  type CheckoutReads,
} from "../utils/git-root.js";
import { oncePerPath } from "../utils/once-per-path.js";
import type { Outcome } from "../utils/outcome.js";

export const CHECKOUT_FRESH_MS = 1_000;
const MAX_PATHS_PER_PROBE = 512;
const MAX_RETAINED_CHARACTERS = 8 * 1024;

function retainMetadata(read: Outcome<string>): boolean {
  switch (read.kind) {
    case "ok":
      return read.value.length <= MAX_RETAINED_CHARACTERS;
    case "failed":
      return read.reason.length <= MAX_RETAINED_CHARACTERS;
    case "absent":
      return true;
  }
}

function observed<T>(
  read: (file: string) => T | Promise<T>,
  discover: (file: string) => T,
  clock: Pick<Timekeeper, "monotonic">,
  retain: (value: T) => boolean = () => true,
) {
  const paths = new Map<string, { value: T; expires: number }>();
  const pending = new Map<string, Promise<T>>();
  const remember = (file: string, value: T): T => {
    paths.delete(file);
    // [LAW:carrying-cost] A path supplied by a session may hold much more
    // than Git's normal metadata. Keep its result local to this observation.
    if (file.length > MAX_RETAINED_CHARACTERS || !retain(value)) return value;
    paths.set(file, { value, expires: clock.monotonic() + CHECKOUT_FRESH_MS });
    if (paths.size > MAX_PATHS_PER_PROBE) {
      const oldest = paths.keys().next();
      if (!oldest.done) paths.delete(oldest.value);
    }
    return value;
  };
  return {
    // [LAW:no-ambient-temporal-coupling] A redraw never extends freshness.
    held: (file: string): T | Promise<T> => {
      const seen = paths.get(file);
      if (seen !== undefined && clock.monotonic() < seen.expires)
        return seen.value;
      const reading = pending.get(file);
      if (reading) return reading;
      const next: Promise<T> = Promise.resolve(read(file))
        .then((value) =>
          pending.get(file) === next ? remember(file, value) : value,
        )
        .finally(() => {
          if (pending.get(file) === next) pending.delete(file);
        });
      pending.set(file, next);
      return next;
    },
    // [LAW:no-ambient-temporal-coupling] A poll already in flight may use
    // its own observation, but cannot overwrite fresher admission evidence.
    fresh: () =>
      oncePerPath((file) => {
        pending.delete(file);
        return remember(file, discover(file));
      }),
  };
}

// [LAW:no-shared-mutable-globals] One owner per host, independent of renderer
// names and session request history. The display canonicalizes directories
// before asking for Git metadata, so aliases share physical probes.
export function checkoutObservations(
  files: CheckoutReads,
  clock: Pick<Timekeeper, "monotonic">,
) {
  const stat = observed(files.stat, checkoutFiles.stat, clock);
  const lstat = observed(files.lstat, checkoutFiles.lstat, clock);
  const realpath = observed(
    files.realpath,
    checkoutFiles.realpath,
    clock,
    retainMetadata,
  );
  const text = observed(files.text, checkoutFiles.text, clock, retainMetadata);
  const held = {
    stat: stat.held,
    lstat: lstat.held,
    realpath: realpath.held,
    text: text.held,
  };
  return {
    location: (dir: string) => readCheckoutLocation(dir, held),
    // [LAW:parse-dont-validate] Repository admission gets fresh proof for its
    // own batch. Its physical observations can warm display, never the reverse.
    discovery: () => {
      const fresh = {
        stat: stat.fresh(),
        lstat: lstat.fresh(),
        realpath: realpath.fresh(),
        text: text.fresh(),
      };
      return {
        checkout: (dir: string) => checkoutOf(dir, fresh),
        worktree: (dir: string) => worktreeLink(dir, fresh),
      };
    },
  };
}
