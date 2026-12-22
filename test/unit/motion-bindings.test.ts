import { MotionError, signal, type Reading, type Vec } from "../../packages/motion/src/contract";
import { Dynamics } from "../../packages/motion/src/dynamics";
import { events } from "../../packages/motion/src/events";
import { rectangle, type Bounds, type Member } from "../../packages/motion/src/geometry";
import { groups } from "../../packages/motion/src/groups";
import { ready } from "../../packages/motion/src/ready";
import { point } from "../../packages/motion/src/values";
import { bindInputs, follow, hold, kick, type Rule } from "../../packages/motion/src/rules";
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

function world() {
  let now = 0;
  const solver = new Dynamics<string>();
  atTestEnd("the motion solver", () => solver.dispose());
  const faults: Array<{ source: object; error: MotionError }> = [];
  const rules = groups<string>({
    apply: claims => solver.configure(now, claims),
    wake() {},
    fault: (source, error) => faults.push({ source, error }),
    deliver(_source, keys, impulse) {
      solver.push(now, keys, impulse);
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
  const kicks = events<Vec>();
  function moving() {
    const w = world(), speed = signal(0.5);
    w.use(...bindInputs([follow("job"), hold("stop")],
      { key: "stop", port: "speed", source: speed },
      { key: "job", port: "kick", source: kicks },
    ));
    w.fit(100);
    w.fit(160);
    return { ...w, speed };
  }
  const live = moving(), control = moving();
  kicks.emit([0.0004, 0]);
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
  kicks.emit([0.0004, 0]);
  const midway = live.sample(50);
  expect(midway.job).toEqual(control.sample(50).job);
  expect(midway.stop.centre[0]).toBeCloseTo(0.1475, 6);
  const arrived = live.sample(75).stop;
  expect(arrived.centre[0]).toBeCloseTo(0.17, 6);
  expect(arrived.velocity).toEqual([0, 0]);
  expect(live.faults).toHaveLength(1);
});

test("equal kick registrations recover after a bad occurrence and stop independently", () => {
  const w = world(), source = events<Vec>(), enabled = signal(true);
  const bindings = bindInputs([follow("job")], { key: "job", port: "kick", source });
  const stop = w.use(...bindings);
  w.select(enabled, on => on ? [kick("job", source)] : []);
  w.fit(100);
  const impulse: Vec = [w.sample(0).job.mass, 0];
  source.emit(point(0.2, 0.4));
  source.emit([NaN, 0]);
  expect(w.faults[0]!.source).toBe(source);
  expect(w.faults[0]!.error.message).toMatch(/kick|impulse/i);
  expect(w.faults[1]!.error.message).toMatch(/kick.*finite/i);
  source.emit(impulse);
  expect(w.sample(0).job.velocity[0]).toBeCloseTo(2, 6);
  enabled.set(false);
  source.emit(impulse);
  expect(w.sample(0).job.velocity[0]).toBeCloseTo(3, 6);
  const peer = world();
  peer.use(...bindings);
  peer.fit(100);
  stop();
  source.emit(impulse);
  expect(peer.sample(0).job.velocity[0]).toBeCloseTo(1, 6);
  expect(w.sample(0).job.velocity[0]).toBeCloseTo(3, 6);
  expect(w.faults).toHaveLength(2);
});

test("conflicting speeds and missing targets leave the placements available", () => {
  const w = world(), speed = { key: "stop", port: "speed", source: signal(1) };
  // Exercise JavaScript callers whose targets cannot be checked by TypeScript.
  function install(rule: Rule<string>, ...inputs: unknown[]) {
    w.use(...Reflect.apply(bindInputs, undefined, [[rule], ...inputs]));
  }
  expect(() => install(hold("stop", { speed: 1 }), speed)).toThrow(MotionError);
  expect(() => install(hold("stop"), speed, speed)).toThrow(MotionError);
  expect(() => install(hold("job"), speed)).toThrow(MotionError);
  w.use(hold("stop"), follow("job"));
  speed.source.set(0);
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
  const stop = w.select(change, switched => bindInputs([hold("stop")],
    { key: "stop", port: "speed", source: switched ? next : original },
  ));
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
