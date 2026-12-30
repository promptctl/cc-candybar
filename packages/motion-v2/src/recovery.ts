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
}
export interface Branch {
  readonly world: World;
  readonly checkpoint?: Checkpoint;
}

// An impulse joint queues island changes that aren't serialized by the
// pinned fork. Keep just the native operations since that boundary, in
// order. No provider access, application decision or live wrapper in replay.
export function mutations(
  { world, checkpoint }: Branch,
  replay?: (change: Mutation) => void,
) {
  function record(kind: "islands" | "local") {
    return <T>(change: Mutation<T>) => {
      checkpoint?.edits.push({ kind, change });
      replay?.(change);
      return change(world);
    };
  }
  return { world, islands: record("islands"), local: record("local") };
}
export type Mutations = ReturnType<typeof mutations>;

type Instruction<T> =
  | { readonly kind: "step"; readonly seconds: number; readonly input: T }
  | { readonly kind: "edit"; readonly apply: Mutation };

export interface Program<T> extends Mutations {
  readonly advance: (seconds: number, input: T, events?: EventQueue) => void;
}

interface Solved<Reading> {
  readonly reading: Reading;
  readonly finish?: (changes: Mutations, reading: Reading) => Reading;
}

// [LAW:no-ambient-temporal-coupling] The duration and each intervening
// native edit belong to the solve that actually ran. Recovery executes
// its accepted instructions without evaluating author policy or evidence.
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
  const attempts: Array<Array<Instruction<T>>> = [];
  function execute(
    world: World,
    instruction: Instruction<T>,
    events?: EventQueue,
  ) {
    if (instruction.kind === "edit") instruction.apply(world);
    else {
      world.timestep = instruction.seconds;
      integrate(world, instruction.input, events);
    }
  }
  function replay({ bytes, edits }: Checkpoint, count: number) {
    const restored = native.restoreSnapshot(bytes);
    try {
      for (const { change } of edits) change(restored);
      for (const entry of attempts.slice(0, count))
        for (const instruction of entry) execute(restored, instruction);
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
      solve: (program: Program<T>) => Solved<Reading>,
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
        const log: Array<Instruction<T>> = [];
        attempts.push(log);
        const operations = mutations({ world: live }, (apply) =>
          log.push({ kind: "edit", apply }),
        );
        const { reading: solved, finish } = solve({
          ...operations,
          advance(seconds, input, events) {
            const instruction = { kind: "step", seconds, input } as const;
            log.push(instruction);
            execute(live, instruction, events);
          },
        });
        let reading = solved;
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
