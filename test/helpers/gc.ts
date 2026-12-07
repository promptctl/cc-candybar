// [LAW:single-enforcer] The one way a test forces a full collection, and the
// one way it asks whether something was collected.

import v8 from "node:v8";
import vm from "node:vm";
import { setImmediate as nextTask } from "node:timers/promises";

let exposed: (() => void) | null = null;

// A full collection, run now. The flag is set the first time a test asks, so
// a worker that never collects keeps V8's defaults.
export function collectGarbage(): void {
  if (exposed === null) {
    v8.setFlagsFromString("--expose_gc");
    exposed = vm.runInNewContext("gc") as () => void;
  }
  exposed();
}

// What a weak reference still holds after a full collection. A WeakRef's
// target is held to the end of the job that made or last read it, so the
// collection waits for the next task.
export async function survivorOf<T extends object>(
  ref: WeakRef<T>,
): Promise<T | undefined> {
  await nextTask();
  collectGarbage();
  return ref.deref();
}
