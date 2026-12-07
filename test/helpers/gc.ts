// [LAW:single-enforcer] The one way a test forces a full collection, and
// what it reads after one: whether something was collected, and the heap in
// use.

import v8 from "node:v8";
import vm from "node:vm";
import { setImmediate as nextTask } from "node:timers/promises";

v8.setFlagsFromString("--expose_gc");
export const collectGarbage = vm.runInNewContext("gc") as () => void;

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

// The heap in use once everything collectable is gone: a second collection
// takes what the first one's finalizers released.
export function heapUsed(): number {
  collectGarbage();
  collectGarbage();
  return process.memoryUsage().heapUsed;
}
