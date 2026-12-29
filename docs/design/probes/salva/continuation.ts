import { rapier as R } from "../../../../packages/motion/src/ready";
import { Playback } from "../../../../packages/motion/src/playback";
import {
  Tank,
  hz,
  initial,
  tank,
  paddleRadius,
  reach,
  type TankState,
} from "./tank";

type Case = "splash" | "pending" | "loaded" | "hand" | "replace";
function same(a: ArrayLike<number>, b: ArrayLike<number>, label: string) {
  if (a.length !== b.length) throw Error(label + " length");
  for (let i = 0; i < a.length; i++)
    if (!Number.isFinite(a[i]) || !Object.is(a[i], b[i]))
      throw Error(label + " differed at component " + i);
}

// Run the same *future* on a live tank and a restored one. No earlier
// inputs or ticks are sent to the worker.
export function trace(
  playback: Playback<TankState, Tank>,
  scenario: Case,
  start: number,
) {
  const t = playback.current;
  const { pipeline, id } = t.liquid!;
  const frames = [];
  let replacement: R.FluidHandle | undefined;
  if (scenario === "replace") {
    const c = t.world.createCollider(
      R.ColliderDesc.ball(paddleRadius)
        .setTranslation(reach, 0)
        .setDensity(t.setup.density),
      t.body,
    );
    pipeline.couple(c);
    const fresh = pipeline.addFluid(new Float32Array([0.1, 0.65]), 1000);
    replacement = fresh;
    frames.push(new Float64Array([c.handle, Number(fresh)]));
  }
  for (let i = 0; i < 150; i++) {
    if (scenario === "hand" && i === 2) t.move(-0.15, 0.65);
    if (scenario === "hand" && i === 12) t.release();
    if (i === 26) t.spin(-1);
    if (i === 56) t.driveVessel("turn");
    // This first interval needs the fraction carried across the checkpoint.
    const previous = t.tick;
    playback.advance(start + ((i + 1) * 1000) / hz - 1);
    if (t.tick !== previous + 1) throw Error("clock phase lost");
    const xy = t.positions()!,
      vel = pipeline.velocities(id);
    const frame = new Float64Array(xy.length + vel.length + 12);
    frame.set(xy);
    frame.set(vel, xy.length);
    let k = xy.length + vel.length;
    for (const body of [t.vessel, t.body]) {
      const p = body.translation(),
        v = body.linvel();
      frame.set([p.x, p.y, body.rotation(), v.x, v.y, body.angvel()], k);
      k += 6;
    }
    frames.push(frame);
    if (replacement !== undefined)
      frames.push(
        new Float64Array([
          ...pipeline.positions(replacement),
          ...pipeline.velocities(replacement),
        ]),
      );
  }
  return frames;
}

export async function continuations(source: string) {
  const url = URL.createObjectURL(
    new Blob([source], { type: "text/javascript" }),
  );
  const scenarios: Case[] = ["splash", "pending", "loaded", "hand", "replace"];
  try {
    for (const scenario of scenarios) {
      const worker = new Worker(url);
      const t = tank(initial);
      try {
        const ticks = (n: number) => {
          for (let i = 0; i < n; i++) t.step();
        };
        ticks(28);
        switch (scenario) {
          case "splash":
            t.spin(1);
            ticks(70);
            break;
          case "pending":
            t.driveVessel("shake");
            break;
          case "loaded":
            t.driveVessel("shake");
            ticks(31);
            break;
          case "hand":
            if (!t.grab(0, 0.5)) throw Error("missed grip");
            t.move(0.37, 0.71);
            ticks(8);
            break;
          case "replace": {
            const { pipeline } = t.liquid!;
            const filler = pipeline.addFluid(
              new Float32Array([0.55, 0.62]),
              1000,
            );
            ticks(5);
            pipeline.removeFluid(filler);
            t.world.removeCollider(t.body.collider(0), true);
            break;
          }
        }
        const playback = new Playback(t, Tank.open, hz, 0);
        const state = playback.capture(2.125);
        const future = new Promise<Float64Array[]>((resolve, reject) => {
          worker.onmessage = (e) =>
            e.data.error ? reject(Error(e.data.error)) : resolve(e.data);
          worker.onerror = (e) => reject(Error(e.message));
          worker.postMessage({ state, scenario });
        });
        const live = trace(playback, scenario, 2.125),
          restored = await future;
        live.forEach((values, i) =>
          same(values, restored[i]!, scenario + " future " + i),
        );
      } finally {
        worker.terminate();
        t.dispose();
      }
    }
    return scenarios;
  } finally {
    URL.revokeObjectURL(url);
  }
}

export function branches() {
  const a = new Playback(tank(initial), Tank.open, hz, 0);
  a.current.driveVessel("shake");
  const saved = a.capture(14.125);
  let b = Playback.restore(structuredClone(saved), Tank.open, hz, 500);
  const before = a.current.body.angvel();
  const invalid = new Error("failed draft");
  try {
    a.edit((t) => {
      const drive = t.capture().drive;
      if (!drive || drive.kind !== "shake") throw Error("missing saved shake");
      Object.assign(drive.center, { 0: 0.5 });
      Object.assign(drive.pulls[0].uv, { 0: 0.7 });
      t.spin(1);
      Object.assign(t.setup, { load: "dense" });
      t.liquid!.pipeline.removeFluid(t.liquid!.id);
      throw invalid;
    });
    throw Error("lost edit failure");
  } catch (error) {
    if (error !== invalid) throw error;
  }
  if (a.current.setup.load !== "water" || saved.state.setup.load !== "water")
    throw Error("draft changed load");
  if (a.current.body.angvel() !== before) throw Error("draft leaked its spin");
  a.advance(17);
  b.advance(502.875);
  if (a.current.tick !== 2 || b.current.tick !== 2)
    throw Error("lost partial tick");
  same(a.current.positions()!, b.current.positions()!, "rollback liquid");
  same(
    a.current.world.takeSnapshot(),
    b.current.world.takeSnapshot(),
    "rollback rigid",
  );
  const held = a.current.body.angvel();
  b.edit((t) => t.spin(1));
  b.advance(538);
  if (
    b.current.body.angvel() < 1 ||
    a.current.body.angvel() !== held ||
    a.current.tick !== 2
  )
    throw Error("branch leaked");
  a.current.dispose();
  b.current.dispose();
  b = Playback.restore(saved, Tank.open, hz, 1000);
  b.pause(1003);
  const paused = b.capture(2500);
  b.current.dispose();
  b = Playback.restore(paused, Tank.open, hz, 3000);
  b.advance(4000);
  if (b.current.tick !== 2 || b.status !== "Paused")
    throw Error("paused restore advanced");
  b.resume(4500);
  b.advance(4510);
  if (Number(b.current.tick) !== 3)
    throw Error("resume caught up suspended time");
  b.current.dispose();

  // Go to sleep on the first of three elapsed ticks, then wake after a long gap.
  const last = tank(initial);
  last.spin(1);
  last.step();
  last.step();
  const playback = new Playback(last, Tank.open, hz, 0);
  for (let now = 26; !last.idle && now < 10000; now += 25)
    playback.advance(now);
  if (!last.idle) throw Error("did not sleep in multi-step frame");
  const tick = last.tick;
  last.driveVessel("turn");
  playback.resume(15000);
  playback.advance(15000);
  if (last.tick !== tick) throw Error("stale ticks reached a new input");
  last.dispose();
}
