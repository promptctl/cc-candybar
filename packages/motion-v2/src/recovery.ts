import { stateLoss } from "./provision.js";
import type { World, EventQueue } from "@promptctl/rapier2d-compat";
import type { LostState } from "./evolution.js";

export class InvalidState extends RangeError {}

function lost(error: unknown) {
  return (
    error instanceof InvalidState || error instanceof WebAssembly.RuntimeError
  );
}

interface Checkpoint {
  readonly bytes: Uint8Array;
  readonly finish?: (world: World) => void;
}

// An attempted step can fail before a destination even exists. Only v2's
// accepted history advances the position in this native input log.
export function recoverable<T>(
  native: Pick<typeof World, "restoreSnapshot">,
  initial: World,
  integrate: (world: World, input: T, events?: EventQueue) => void,
) {
  let live = initial;
  let accepted = 0;
  let saved: Checkpoint | undefined;
  let proposed: Checkpoint | undefined;
  const attempts: T[] = [];
  function replay({ bytes, finish }: Checkpoint, count: number) {
    const restored = native.restoreSnapshot(bytes);
    try {
      finish?.(restored);
      for (const entry of attempts.slice(0, count)) integrate(restored, entry);
    } catch (error) {
      restored.free();
      throw error;
    }
    return restored;
  }
  return {
    // A topology proposal may follow an uncommitted step. Copy only
    // the accepted branch and leave both history and native state intact.
    copy() {
      if (
        saved &&
        (attempts.length !== accepted || (saved.finish && !accepted))
      )
        return replay(saved, accepted);
      let snapshot;
      try {
        snapshot = live.takeSnapshot();
      } catch (error) {
        if (lost(error)) throw { [stateLoss]: error };
        throw error;
      }
      return native.restoreSnapshot(snapshot);
    },
    publish() {
      if (proposed) {
        saved = proposed;
        proposed = undefined;
        attempts.length = 0;
      }
      accepted = attempts.length;
    },
    step<Reading>(
      seconds: number,
      input: T,
      measure: (world: World) => Reading,
      events?: EventQueue,
      finish?: (world: World) => void,
    ): LostState | { kind: "advanced"; reading: Reading } {
      proposed = undefined;
      if (saved && accepted !== attempts.length) {
        try {
          const restored = replay(saved, accepted);
          live.free();
          live = restored;
          attempts.length = accepted;
        } catch (error) {
          return { kind: "lost state", error };
        }
      }
      try {
        if (!saved || attempts.length === 128) {
          live.timestep = seconds;
          saved = { bytes: live.takeSnapshot() };
          accepted = 0;
          attempts.length = 0;
        }
        attempts.push(input);
        integrate(live, input, events);
        const reading = measure(live);
        if (finish) {
          // In this fork, restoring a just-removed joint can change the
          // later sleep tick. Restore the solve, then redo its end edit.
          proposed = { bytes: live.takeSnapshot(), finish };
          finish(live);
        }
        return { kind: "advanced", reading };
      } catch (error) {
        if (lost(error)) return { kind: "lost state", error };
        throw error;
      }
    },
    retire() {
      live.free();
    },
  };
}
