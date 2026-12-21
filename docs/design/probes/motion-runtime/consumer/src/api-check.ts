// Rapier 0.21's API as a consumer writes it. tsc checks this file; nothing
// runs it.
import RAPIER from "@dimforge/rapier2d-compat";

export async function current() {
  await RAPIER.init();
  const world = new RAPIER.World({ x: 0, y: -9.81 });
  const events = new RAPIER.EventQueue(true);
  world.step(events);
  events.drainCollisionEvents((a: number, b: number, started: boolean) => [a, b, started]);
  world.free();
}

