// What the compiler says about Rapier's version-specific API. tsc checks this
// file; nothing runs it.
import RAPIER from "@dimforge/rapier2d-compat";

export async function current() {
  await RAPIER.init();
  const world = new RAPIER.World({ x: 0, y: -9.81 });
  const events = new RAPIER.EventQueue(true);
  world.step(events);
  events.drainCollisionEvents((a: number, b: number, started: boolean) => [a, b, started]);
  world.free();
}

export async function older() {
  // @ts-expect-error 0.21 declares init() with no parameters; earlier releases took a module or path.
  await RAPIER.init({ module_or_path: "rapier.wasm" });
}
