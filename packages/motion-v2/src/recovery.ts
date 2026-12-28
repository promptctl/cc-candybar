import type { World } from "@promptctl/rapier2d-compat";
import type { LostState } from "./evolution.js";

export class InvalidState extends RangeError {}

// An attempted step can fail before a destination even exists. Only v2's
// accepted history advances the position in this native input log.
export function recoverable<T>(
  native: Pick<typeof World, "restoreSnapshot">,
  initial: World,
  integrate: (world: World, input: T) => void,
) {
  let live = initial;
  let base = 0;
  let saved: Uint8Array | undefined;
  const attempts: T[] = [];
  function restore(data: Uint8Array, count: number) {
    const restored = native.restoreSnapshot(data);
    try {
      for (const entry of attempts.slice(0, count)) integrate(restored, entry);
    } catch (error) {
      restored.free();
      throw error;
    }
    live.free();
    live = restored;
    attempts.length = count;
  }
  return {
    step<Reading>(
      accepted: number,
      seconds: number,
      input: T,
      measure: (world: World) => Reading,
    ): LostState | { kind: "advanced"; reading: Reading } {
      if (saved && accepted !== base + attempts.length) {
        try {
          restore(saved, accepted - base);
        } catch (error) {
          return { kind: "lost state", error };
        }
      }
      try {
        if (!saved || attempts.length === 128) {
          live.timestep = seconds;
          saved = live.takeSnapshot();
          base = accepted;
          attempts.length = 0;
        }
        attempts.push(input);
        integrate(live, input);
        return { kind: "advanced", reading: measure(live) };
      } catch (error) {
        if (
          error instanceof InvalidState ||
          error instanceof WebAssembly.RuntimeError
        )
          return { kind: "lost state", error };
        throw error;
      }
    },
    retire() {
      live.free();
    },
  };
}
