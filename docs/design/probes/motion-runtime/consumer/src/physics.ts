// The optional WebAssembly dependency, in its own chunk. Rapier's compat build
// carries its module as base64, so it needs no fetch and no bundler support
// for `.wasm` imports.
import RAPIER from "@dimforge/rapier2d-compat";
import { hashDoubles } from "./probe";

// Rapier exposes no handle on its linear memory, so the probe keeps the one
// instance it creates. [LAW:effects-at-boundaries] exception: a probe-only
// wrapper around the realm's instantiate, removed once init has run.
async function initialised() {
  const original = WebAssembly.instantiate;
  let memory: WebAssembly.Memory | undefined;
  WebAssembly.instantiate = (async (...args: Parameters<typeof original>) => {
    const result = await original(...args);
    const source = result as WebAssembly.WebAssemblyInstantiatedSource | WebAssembly.Instance;
    const instance = source instanceof WebAssembly.Instance ? source : source.instance;
    memory = instance.exports.memory as WebAssembly.Memory;
    return result;
  }) as typeof original;
  const started = performance.now();
  try {
    await RAPIER.init();
  } finally {
    WebAssembly.instantiate = original;
  }
  if (!memory) throw new Error("Rapier initialised without instantiating a module this probe saw");
  return { memory, initMs: +(performance.now() - started).toFixed(1) };
}

// A fixed scene: a floor and a grid of falling balls, stepped at 60 Hz.
function scene(bodies: number) {
  const world = new RAPIER.World({ x: 0, y: -9.81 });
  world.createCollider(RAPIER.ColliderDesc.cuboid(20, 0.5));
  const handles = Array.from({ length: bodies }, (_, i) => {
    const body = world.createRigidBody(RAPIER.RigidBodyDesc.dynamic().setTranslation((i % 10) - 4.5 + (i % 3) * 0.01, 2 + Math.floor(i / 10) * 1.1));
    world.createCollider(RAPIER.ColliderDesc.ball(0.4).setRestitution(0.3), body);
    return body;
  });
  return { world, handles };
}

export async function measure() {
  const { memory, initMs } = await initialised();
  const { world, handles } = scene(40);
  const stepStarted = performance.now();
  for (let i = 0; i < 600; i++) world.step();
  const stepMs = +(performance.now() - stepStarted).toFixed(1);
  const state = hashDoubles(handles.flatMap((body) => [body.translation().x, body.translation().y, body.rotation()]));
  world.free();

  // Linear memory never shrinks, so a leak shows as growth across cycles.
  const memoryBytes = [memory.buffer.byteLength];
  for (let cycle = 0; cycle < 20; cycle++) {
    const busy = scene(300);
    for (let i = 0; i < 10; i++) busy.world.step();
    busy.world.free();
    memoryBytes.push(memory.buffer.byteLength);
  }
  return { version: RAPIER.version(), initMs, steps600Of40BallsMs: stepMs, stateHashAfter600Steps: state, memoryBytesAcross20Cycles: { first: memoryBytes[0], afterFirstCycle: memoryBytes[1], last: memoryBytes[memoryBytes.length - 1] } };
}
