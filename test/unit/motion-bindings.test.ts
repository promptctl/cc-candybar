import { MotionError, signal, type Reading } from "../../packages/motion/src/contract";
import { Dynamics } from "../../packages/motion/src/dynamics";
import { events } from "../../packages/motion/src/events";
import { rectangle, type Bounds, type Member } from "../../packages/motion/src/geometry";
import { groups } from "../../packages/motion/src/groups";
import { ready } from "../../packages/motion/src/ready";
import { impulse, point, type Impulse } from "../../packages/motion/src/values";
import { follow, hold, kick, solid, type Claims } from "../../packages/motion/src/rules";
import { atTestEnd } from "../helpers/test-end";

beforeAll(() => {
  jest.useFakeTimers();
  return ready();
});
afterAll(() => {
  jest.useRealTimers();
});

function box(x: number): Member<Bounds> {
  return { status: "fitted", sheet: { originPx: [x, 0], sizePx: [20, 20], triangles: rectangle(0, 0, 20, 20) } };
}

function world(onDelivery?: (push: Impulse) => void) {
  let now = 0;
  const solver = new Dynamics<string>();
  atTestEnd("the motion solver", () => solver.dispose());
  const faults: Array<{ source: object; error: MotionError }> = [];
  const rules = groups<string>({
    apply: ({ claims }) => solver.configure(now, claims),
    published() {},
    fault: (source, error) => faults.push({ source, error }),
    deliver(_source, keys, impulse) {
      solver.push(now, keys, impulse);
      onDelivery?.(impulse);
      return () => {};
    },
  });
  atTestEnd("the live inputs", rules.dispose);
  function fit(stop: number) {
    solver.fit(now, { kind: "refit", members: new Map([["job", box(0)], ["stop", box(stop)]]) });
  }
  function sample(ms: number) {
    now = ms;
    const [job, stop] = solver.sample(now).observation.pieces;
    return { job: job!, stop: stop! };
  }
  return { ...rules, faults, fit, sample };
}

test("a refused speed preserves the next step and the pin can still change speed en route", () => {
  const kicks = events<Impulse>();
  function moving() {
    const w = world(), speed = signal(0.5);
    w.use(follow("job"), hold("stop", { speed }), kick("job", kicks));
    w.fit(100);
    w.fit(160);
    return { ...w, speed };
  }
  const live = moving(), control = moving();
  kicks.emit(impulse(0.0004, 0));
  // [LAW:behavior-not-structure] Splitting a tick at a refused input would
  // also change the spring's next step, even if the pin kept its velocity.
  const before = live.sample(12);
  expect(before.stop.velocity[0]).toBeCloseTo(0.5, 6);
  expect(before.job.velocity[0]).toBeGreaterThan(0);
  control.sample(12);
  live.speed.set(0);
  expect(live.faults[0]!.source).toBe(live.speed);
  expect(live.faults[0]!.error.message).toMatch(/stop/i);
  expect(live.faults[0]!.error.message).toMatch(/speed.*positive/i);
  expect(live.sample(17)).toEqual(control.sample(17));
  live.speed.set(0.5);
  expect(live.sample(25)).toEqual(control.sample(25));
  live.speed.set(1);
  kicks.emit(impulse(0.0004, 0));
  const midway = live.sample(50);
  expect(midway.job).toEqual(control.sample(50).job);
  expect(midway.stop.centre[0]).toBeCloseTo(0.1475, 6);
  const arrived = live.sample(75).stop;
  expect(arrived.centre[0]).toBeCloseTo(0.17, 6);
  expect(arrived.velocity).toEqual([0, 0]);
  expect(live.faults).toHaveLength(1);
});

test("equal kick registrations recover after a bad occurrence and stop independently", () => {
  const w = world(), source = events<Impulse>(), enabled = signal(true);
  const bindings = [follow("job"), kick("job", source)];
  const stop = w.use(...bindings);
  w.select(enabled, on => on ? [kick("job", source)] : []);
  w.fit(100);
  const push = impulse(w.sample(0).job.mass, 0);
  // JavaScript can send values that the public declarations reject.
  Reflect.apply(source.emit, source, [point(0.2, 0.4)]);
  Reflect.apply(source.emit, source, [[NaN, 0]]);
  expect(w.faults[0]!.source).toBe(source);
  expect(w.faults[0]!.error.message).toMatch(/kick|impulse/i);
  expect(w.faults[1]!.error.message).toMatch(/kick.*impulse/i);
  source.emit(push);
  expect(w.sample(0).job.velocity[0]).toBeCloseTo(2, 6);
  enabled.set(false);
  source.emit(push);
  expect(w.sample(0).job.velocity[0]).toBeCloseTo(3, 6);
  const peer = world();
  peer.use(...bindings);
  peer.fit(100);
  stop();
  source.emit(push);
  expect(peer.sample(0).job.velocity[0]).toBeCloseTo(1, 6);
  expect(w.sample(0).job.velocity[0]).toBeCloseTo(3, 6);
  expect(w.faults).toHaveLength(2);
});

test("the emitting and read-only handles deliver to both targets through the same route", () => {
  const source = events<Impulse>();
  const { emit, ...feed } = source;
  const peer = world();
  peer.use(follow("job"), follow("stop"), kick("job", source), kick("stop", feed));
  peer.fit(100);
  emit(impulse(peer.sample(0).job.mass, 0));
  const { job, stop } = peer.sample(0);
  expect(job.velocity[0]).toBeCloseTo(1, 6);
  expect(stop.velocity[0]).toBeCloseTo(1, 6);
});

test("retargeting a peer during delivery affects the nested kick and preserves the original kicks", () => {
  const source = events<Impulse>(), switched = signal(false);
  const first = world(([x]) => {
    if (x === 0) return;
    switched.set(true);
    source.emit(impulse(0, x));
  });
  first.use(follow("job"), kick("job", source));
  first.fit(100);
  const peer = world();
  peer.use(follow("job"), follow("stop"));
  peer.select(switched, on => on
    ? [kick("stop", source)]
    : [kick("job", source), kick("job", source)]);
  peer.fit(100);
  const notices: Impulse[] = [];
  source.listen(push => notices.push(push));

  // [LAW:behavior-not-structure] Perpendicular impulses leave each
  // occurrence's recipients and multiplicity visible in the final velocities.
  const { mass } = peer.sample(0).job;
  source.emit(impulse(mass, 0));
  const { job, stop } = peer.sample(0);
  expect(job.velocity).toEqual([expect.closeTo(2, 6), 0]);
  expect(stop.velocity).toEqual([0, expect.closeTo(1, 6)]);
  expect(notices).toEqual([[mass, 0], [0, mass]]);
});

test("unknown settings and conflicting owners leave the placements available", () => {
  const w = world(), speed = signal(1);
  expect(() => Reflect.apply(hold, undefined, ["stop", { speeed: speed }])).toThrow(/speeed/);
  expect(() => Reflect.apply(solid, undefined, ["job", { friction: speed, restitution: 0, speed }])).toThrow(/speed/);
  expect(() => w.use(hold("stop", { speed }), hold("stop", { speed }))).toThrow(/Duplicate hold/);
  w.use(hold("stop"), follow("job"));
  speed.set(0);
  expect(w.faults).toEqual([]);
});

test("a speed reading can replace its own installation without publishing its stale result", () => {
  const w = world(), change = signal(false);
  let replace = false, stops = 0, reads = 0;
  let notify = () => {};
  const original: Reading<number> = {
    subscribe(run) {
      notify = run;
      return () => { stops++; };
    },
    get() {
      reads++;
      if (replace) change.set(true);
      return 0.1;
    },
  };
  const next = signal(0.5);
  const stop = w.select(change, switched => [hold("stop", { speed: switched ? next : original })]);
  w.fit(100);
  w.fit(160);
  replace = true;
  notify();
  notify();
  expect(reads).toBe(2);
  expect(stops).toBe(1);
  expect(w.sample(50).stop.velocity[0]).toBeCloseTo(0.5, 6);
  stop();
  next.set(-1);
  expect(w.faults).toEqual([]);
});

test("two moving stops take one speed change at the same instant", () => {
  const solver = new Dynamics<string>();
  atTestEnd("paired stops", () => solver.dispose());
  let date = 0;
  // [LAW:behavior-not-structure] A second configuration has a later
  // physical date, so two callbacks for one source would separate the pins.
  const w = groups<string>({
    apply({ claims }) {
      const changed = solver.configure(date, claims);
      if (date) date += 12;
      return changed;
    },
    fault(_source, error) { throw error; },
    published() {},
    deliver() { throw Error("Unexpected kick"); },
  });
  atTestEnd("paired controls", w.dispose);
  const speed = signal(0.2);
  const stop = w.use(hold("first", { speed }));
  w.select(signal(true), on => on ? [hold("second", { speed })] : []);
  for (const x of [0, 80])
    solver.fit(0, { kind: "refit", members: new Map([["first", box(x)], ["second", box(120 + x)]]) });
  date = 12;
  speed.set(0.4);
  const [first, second] = solver.sample(50).observation.pieces;
  expect(first!.centre[0]).toBeCloseTo(0.01 + 0.012 * 0.2 + 0.038 * 0.4, 6);
  expect(second!.centre[0] - first!.centre[0]).toBeCloseTo(0.12, 6);
  date = 50;
  stop();
  speed.set(0.1);
  expect(solver.sample(80).observation.pieces[1]!.velocity[0]).toBeCloseTo(0.1, 6);
});

test("a reading gives independent selectors a single, reversible handoff", () => {
  const w = world(), mode = signal("spring");
  // Acquirer first on the forward transfer, last on the way back.
  w.select(mode, value => value === "spring" ? [] : [hold("job")]);
  w.select(mode, value => value === "pin" ? [] : [follow("job")]);
  const hits = events<Impulse>();
  w.use(kick("job", hits));
  w.fit(100);
  hits.emit(impulse(0.0004, 0));
  const moving = w.sample(12).job;
  expect(moving.velocity[0]).toBeGreaterThan(0);
  mode.set("conflict");
  expect(w.faults).toHaveLength(1);
  expect(w.faults[0]!.source).toBe(mode);
  expect(w.sample(12).job).toEqual(moving);
  mode.set("pin");
  const pinned = w.sample(24).job;
  expect(pinned.velocity).toEqual([0, 0]);
  expect(w.sample(50).job.centre).toEqual(pinned.centre);
  mode.set("spring");
  expect(w.sample(75).job.velocity[0]).toBeLessThan(0);
  expect(w.faults).toHaveLength(1);
});

test("a shared value must satisfy each setting, and a different reading can still edit the surface", () => {
  const shared = signal(0.4), friction = signal(0.3);
  let samples = 0, subscriptions = 0;
  const source = {
    get() { samples++; return shared.get(); },
    subscribe(changed: () => void) {
      subscriptions++;
      const off = shared.subscribe(changed);
      return () => { subscriptions--; off(); };
    },
  };
  const accepted: Claims<string>[] = [], faults: MotionError[] = [];
  const w = groups<string>({
    apply({ claims }) { accepted.push(claims); return false; },
    fault(_source, error) { faults.push(error); },
    published(changed) { if (changed) throw Error("No fitted controls"); },
    deliver() { throw Error("Unexpected impulse"); },
  });
  atTestEnd("shared controls", w.dispose);
  const a = w.use(hold("stop", { speed: source }));
  const b = w.use(solid("job", { friction, restitution: source }));
  const c = w.select(source, n => n > 0.5 ? [follow("job")] : []);
  expect(subscriptions).toBe(1);
  const before = accepted.length;
  shared.set(1.5);
  expect(accepted).toHaveLength(before);
  expect(faults[0]!.message).toMatch(/job\.solid\.restitution.*at most one/);
  friction.set(0.7);
  expect(accepted.at(-1)!.solids.get("job")).toEqual({ friction: 0.7, restitution: 0.4, fragmentContacts: "all" });
  expect(accepted.at(-1)!.drives.get("stop")).toEqual({ kind: "hold", speed: 0.4 });
  expect(accepted.at(-1)!.drives.has("job")).toBe(false);
  shared.set(0.8);
  expect(accepted).toHaveLength(before + 2);
  expect(accepted.at(-1)!.drives.get("job")?.kind).toBe("follow");
  expect(accepted.at(-1)!.solids.get("job")!.restitution).toBe(0.8);
  expect(samples).toBe(3);
  a(); c();
  expect(subscriptions).toBe(1);
  b();
  expect(subscriptions).toBe(0);
  expect(faults).toHaveLength(1);
});

test("sampling a new speed preserves a change to an unrelated installation", () => {
  const w = world();
  const locked = signal(false);
  w.select(locked, on => on ? [hold("job")] : [follow("job")]);
  w.fit(100);
  const speed: Reading<number> = {
    subscribe(notify) { notify(); return () => {}; },
    get() { locked.set(true); return 0.5; },
  };
  const kicks = events<Impulse>();
  w.use(hold("stop", { speed }), kick("job", kicks));
  w.fit(160);
  kicks.emit(impulse(0.001, 0));
  const { job, stop } = w.sample(25);
  expect(job.velocity).toEqual([0, 0]);
  expect(stop.velocity[0]).toBeCloseTo(0.5, 6);
  expect(w.faults).toEqual([]);
});

test("nested selectors share their first sample and keep independent lifetimes", () => {
  const w = world(), value = signal(true);
  let reads = 0, subscriptions = 0;
  const on = {
    get() { reads++; return value.get(); },
    subscribe(refresh: () => void) {
      subscriptions++;
      const off = value.subscribe(refresh);
      return () => { subscriptions--; off(); };
    },
  };
  let inner: (() => void) | undefined;
  const outer = w.select(on, active => {
    inner ??= w.select(on, enabled => enabled ? [hold("stop")] : []);
    return active ? [follow("job")] : [];
  });
  expect(reads).toBe(1);
  expect(subscriptions).toBe(1);
  expect(() => w.use(hold("job"))).toThrow(/drive/);
  outer();
  expect(() => w.use(hold("stop"))).toThrow(/Duplicate/);
  value.set(false);
  w.use(hold("stop"));
  expect(reads).toBe(2);
  inner!();
  expect(subscriptions).toBe(0);
  expect(w.faults).toEqual([]);
});

test("a selector installed during a shared change joins that change once", () => {
  const w = world(), locked = signal(false);
  const seen: boolean[] = [];
  let added = false;
  w.select(locked, on => {
    seen.push(on);
    if (on && !added) {
      added = true;
      w.select(locked, active => active ? [hold("job")] : [follow("job")]);
    }
    return [];
  });
  const hits = events<Impulse>();
  w.use(kick("job", hits));
  w.fit(100);
  locked.set(true);
  hits.emit(impulse(0.001, 0));
  expect(w.sample(0).job.velocity).toEqual([0, 0]);
  expect(seen).toEqual([false, true]);
  locked.set(false);
  hits.emit(impulse(0.001, 0));
  expect(w.sample(0).job.velocity[0]).toBeGreaterThan(0);
  expect(w.faults).toEqual([]);
});

test("a new selector cannot install an old choice after a shared reading changes", () => {
  const w = world(), locked = signal(false);
  w.select(locked, on => on ? [hold("job")] : [follow("job")]);
  const speed = {
    subscribe() { return () => {}; },
    get() { locked.set(true); return 0.5; },
  };
  expect(() => w.select(locked, on => on ? [] : [hold("stop", { speed })])).toThrow(/changed during installation/);
  const hits = events<Impulse>();
  w.use(hold("stop"), kick("job", hits));
  w.fit(100);
  hits.emit(impulse(0.001, 0));
  expect(w.sample(0).job.velocity).toEqual([0, 0]);
  expect(w.faults).toEqual([]);
});

test("a source changed during installation cannot leave a stale claim or a listener", () => {
  const w = world();
  const first = signal(0.2);
  let stops = 0;
  const second = {
    subscribe() { return () => { stops++; }; },
    get() { first.set(0.3); return 0.4; },
  };
  expect(() => w.use(hold("job", { speed: first }), hold("stop", { speed: second }))).toThrow(MotionError);
  expect(stops).toBe(1);
  first.set(-1);
  expect(w.faults).toEqual([]);
  w.use(follow("job"), hold("stop", { speed: second }));
});
