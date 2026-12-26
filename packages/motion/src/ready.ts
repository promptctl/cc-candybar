import * as rapier from "@dimforge/rapier2d-compat";

export { rapier };

// [LAW:no-shared-mutable-globals] exception: Rapier has one WASM module.
// Only this loader starts it. Concurrent devices share an attempt. On a
// failed attempt the next explicit device creation can try again.
let starting: Promise<void> | undefined;
export function ready() {
  starting ??= rapier.init().catch((cause: unknown) => {
    starting = undefined;
    throw cause;
  });
  return starting;
}
