import { stateLoss } from "./provision.js";
import type { World, EventQueue } from "@promptctl/rapier2d-compat";
import type { LostState } from "./evolution.js";

export class InvalidState extends RangeError {}

function lost(error: unknown) {
  return (
    error instanceof InvalidState || error instanceof WebAssembly.RuntimeError
  );
}

type Mutation<T = unknown> = (world: World) => T;
interface Checkpoint {
  readonly bytes: Uint8Array;
  readonly edits: Array<{ kind: "local" | "islands"; change: Mutation }>;
  seconds?: number;
}
export interface Branch {
  readonly world: World;
  readonly checkpoint?: Checkpoint;
}

// An impulse joint queues island changes that aren't serialized by the
// pinned fork. Keep just the native operations since that boundary, in
// order. No provider access, application decision or live wrapper in replay.
export function mutations({ world, checkpoint }: Branch) {
  function record(kind: "islands" | "local") {
    return <T>(change: Mutation<T>) => {
      checkpoint?.edits.push({ kind, change });
      return change(world);
    };
  }
  return { world, islands: record("islands"), local: record("local") };
}
export type Mutations = ReturnType<typeof mutations>;

// An attempted step can fail before a destination even exists. Only v2's
// accepted history advances the position in this native input log.
export function recoverable<T>(
  native: Pick<typeof World, "restoreSnapshot">,
  initial: Branch,
  integrate: (world: World, input: T, events?: EventQueue) => void,
) {
  let live = initial.world;
  let accepted = 0;
  let saved = initial.checkpoint?.edits.some((e) => e.kind === "islands")
    ? initial.checkpoint
    : undefined;
  let proposed: Checkpoint | undefined;
  const attempts: T[] = [];
  function replay({ bytes, edits, seconds }: Checkpoint, count: number) {
    const restored = native.restoreSnapshot(bytes);
    try {
      for (const { change } of edits) change(restored);
      if (seconds) restored.timestep = seconds;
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
    copy(): Branch {
      if (saved && !accepted && saved.edits.length) {
        return {
          world: replay(saved, 0),
          checkpoint: { bytes: saved.bytes, edits: saved.edits.slice() },
        };
      }
      if (saved && attempts.length !== accepted) {
        const world = replay(saved, accepted);
        try {
          return {
            world,
            checkpoint: { bytes: world.takeSnapshot(), edits: [] },
          };
        } catch (error) {
          world.free();
          throw error;
        }
      }
      let bytes;
      try {
        bytes = live.takeSnapshot();
      } catch (error) {
        if (lost(error)) throw { [stateLoss]: error };
        throw error;
      }
      return {
        world: native.restoreSnapshot(bytes),
        checkpoint: { bytes, edits: [] },
      };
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
      finish?: (changes: Mutations, reading: Reading) => Reading,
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
          saved = { bytes: live.takeSnapshot(), edits: [] };
          accepted = 0;
          attempts.length = 0;
        }
        attempts.push(input);
        if (!accepted) {
          saved.seconds = seconds;
          live.timestep = seconds;
        }
        integrate(live, input, events);
        let reading = measure(live);
        if (finish) {
          // In this fork, restoring a just-removed joint can change the
          // later sleep tick. Restore the solve, then redo its end edit.
          proposed = { bytes: live.takeSnapshot(), edits: [] };
          reading = finish(
            mutations({ world: live, checkpoint: proposed }),
            reading,
          );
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
