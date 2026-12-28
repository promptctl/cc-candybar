import type { World } from "@promptctl/rapier2d-compat";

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
  return {
    step(accepted: number, seconds: number, input: T) {
      if (saved && accepted !== base + attempts.length) {
        const restored = native.restoreSnapshot(saved);
        try {
          for (const entry of attempts.slice(0, accepted - base))
            integrate(restored, entry);
        } catch (error) {
          restored.free();
          throw error;
        }
        live.free();
        live = restored;
        attempts.length = accepted - base;
      }
      if (!saved || attempts.length === 128) {
        live.timestep = seconds;
        saved = live.takeSnapshot();
        base = accepted;
        attempts.length = 0;
      }
      attempts.push(input);
      integrate(live, input);
      return live;
    },
    retire() {
      live.free();
    },
  };
}
