import { init } from "@promptctl/rapier2d-compat";

// The fork decodes its embedded bytes on each call, even after WASM is ready.
// Share that work across callers. Each simulation owns its own world.
let ready: Promise<void> | undefined;
export function initializeRapier(): Promise<void> {
  return (ready ??= init().catch((error: unknown) => {
    ready = undefined;
    throw error;
  }));
}
