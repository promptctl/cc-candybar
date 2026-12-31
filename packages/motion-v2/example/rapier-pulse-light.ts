import {
  accepted,
  createTimedWorld,
  current,
  directionalSource,
  measurements,
  mountedSource,
  whole,
  type Evolution,
  type Need,
  type Tick,
} from "@promptctl/candymotion";
import {
  assembly,
  contactOf,
  type Body,
  type BodyId,
  type Contact,
} from "@promptctl/candymotion/rapier";
import { R } from "./rapier-load.js";
import { nativeCost, counted } from "./rapier-counters.js";
import { ms, step } from "./drive.js";
import {
  point,
  poseAt,
  samePose,
  tick,
  type SourcePlacement,
} from "./source-field.js";
import { meter, closeTo, type LightReading } from "./light-probe.js";
import { result } from "./result.js";

type Hit = Extract<Contact, { kind: "solved" }>;
const flashes = measurements({ exact: (hit: Hit) => hit });
const shoe = (x: number, vx: number): Body => ({
  id: Symbol("lamp"),
  x,
  y: 0.54,
  friction: 0,
  shape: { kind: "box", halfWidth: 1, halfHeight: 0.5 },
  motion: { kind: "dynamic", density: 1, vx, vy: -4 },
});
const floor: Body = {
  id: Symbol("support"),
  x: 0,
  y: -0.5,
  friction: 0,
  shape: { kind: "box", halfWidth: 10, halfHeight: 0.5 },
  motion: { kind: "fixed" },
};

function impact(
  contacts: readonly Contact[],
  a: BodyId,
  b: BodyId,
  minimum: number,
) {
  return contacts.find(
    (hit): hit is Hit =>
      hit.kind === "solved" &&
      hit.began &&
      ((hit.from === a && hit.to === b) || (hit.to === a && hit.from === b)) &&
      Math.hypot(hit.impulse.x, hit.impulse.y) >= minimum,
  );
}

// The meter asks for the midpoint and end, as well as any intervening motion.
function flash(start: number, when: Tick) {
  const half = 10;
  const duration = 2 * half;
  const age = when.value - start;
  const intensity = {
    unit: "W/sr" as const,
    value: 8 * Math.max(0, 1 - age / duration),
  };
  const needs: Array<Need<never>> = [];
  if (age < duration) {
    // Appointments name the start of the step that publishes the reading.
    const due = start + (age < half ? half : duration) - 1;
    const cause = "measure flash";
    needs.push(
      due === when.value
        ? { kind: "advance", cause }
        : { kind: "at", tick: tick(due), cause },
    );
  }
  return { intensity, needs };
}

function scene(bodies: readonly Body[], gravity = 0) {
  const cost = nativeCost();
  const w = createTimedWorld(Symbol(), step);
  const [state] = result(
    w.edit((d) =>
      assembly(
        d,
        { ...R, ...counted(R, () => cost) },
        {
          gravity: { x: 0, y: gravity },
          bodies,
        },
      ),
    ),
  );
  const frame = () => result(w.read(state));
  function fit(box: Body, minimum: number, target = floor, mount = box) {
    const id = frame().member(mount.id)!;
    const striker = frame().member(box.id)!;
    const other = frame().member(target.id)!;
    const tip = directionalSource(
      { frame: { local: id }, x: 0.3, y: 0 },
      [-1, 0],
    );
    const read = meter(point(box.x - 0.5, 0.5), [1, 0]);
    const probe = result(
      w.install<LightReading | undefined>(
        { id: Symbol("meter"), initial: undefined },
        (value) => value,
      ),
    );
    let evaluations = 0;
    type Inputs = readonly [SourcePlacement | undefined, Hit | undefined];
    const rule: Evolution<
      number | undefined,
      Inputs,
      readonly [LightReading | undefined],
      "onset"
    > = {
      initial: undefined,
      evolve(prior, [pose, hit], interval) {
        evaluations++;
        const when = interval.end;
        const onset = hit?.interval.end.value === when.value ? hit : undefined;
        const start = onset ? when.value : prior;
        if (!pose || start === undefined)
          return { next: undefined, output: [undefined], needs: [] };
        const { intensity, needs } = flash(start, when);
        const reading = read(id, mountedSource(pose, tip).at, intensity, when);
        return {
          next: start,
          output: [reading],
          needs,
          occurrences: onset ? [flashes.at(interval.step, "onset", onset)] : [],
        };
      },
    };
    const [owner] = result(
      w.edit(
        (d) =>
          [
            d.evolve(
              [whole(probe, Object.is)],
              rule,
              ["placement", "strike"],
              {
                placement: current(state, (f) => poseAt(f.get(id)), samePose),
                strike: current(
                  state,
                  (f) => impact(f.contacts, striker, other, minimum),
                  Object.is,
                ),
              },
              (placement, strike) => [placement, strike] as const,
            ),
          ] as const,
      ),
    );
    return {
      probe,
      id,
      owner,
      read: () => result(w.read(probe)),
      count: () => evaluations,
    };
  }
  return { w, frame, state, fit, cost };
}

function slide(reverse: boolean, refuse: boolean, rate: number) {
  const box = shoe(0, 10);
  const { w, frame, fit, cost, state } = scene(
    reverse ? [floor, box] : [box, floor],
  );
  const lamp = fit(box, 1);
  const seen: LightReading[] = [];
  const reader = result(w.subscribe(lamp.owner));
  const view = result(
    w.watch(
      [accepted(lamp.probe, (v) => v, Object.is)],
      (v) => v,
      ({ result: v }) => {
        if (v) seen.push(v);
      },
    ),
  );
  result(w.time.setRate(rate));
  let proposed: LightReading | undefined;
  const veto = refuse
    ? result(
        w.connect(
          [
            {
              role: "meter",
              accepts(value: LightReading | undefined) {
                proposed = value;
                return !value;
              },
            },
          ] as const,
          { meter: lamp.probe },
        ),
      )
    : undefined;
  let attempt = w.time.elapse(ms(25 / rate));
  if (veto) {
    if (
      attempt.accepted ||
      !proposed ||
      w.time.tick.value !== 1 ||
      w.time.backlog !== 1 ||
      w.time.remainder.decimal !== "5" ||
      attempt.transfers.length ||
      attempt.occurrences.length ||
      seen.length ||
      lamp.read() ||
      reader.read().length ||
      frame().contacts.length ||
      cost.steps !== 2
    )
      throw Error("refused flash leaked or never reached the meter");
    closeTo(proposed.irradiance.value, 8);
    closeTo(frame().get(lamp.id)!.x, 0.1);
    result(w.withdraw(veto));
    attempt = w.time.elapse(ms(0));
  }
  result(attempt);
  const events = reader.read();
  const event = events[0];
  const hit = frame().contacts[0];
  if (
    events.length !== 1 ||
    !event ||
    event.kind !== "occurrence" ||
    !hit ||
    hit.kind !== "solved" ||
    flashes.read(event) !== hit ||
    event.tick.value !== 2 ||
    !attempt.occurrences.some(
      (e) => contactOf(e) === hit && e.revision === event.revision,
    ) ||
    !attempt.transfers.some(
      (t) =>
        t.kind === "solved" &&
        t.amount === hit &&
        t.revision === event.revision,
    ) ||
    w.time.backlog !== 0 ||
    w.time.remainder.decimal !== "5" ||
    seen.length !== 1 ||
    seen[0] !== lamp.read()
  )
    throw Error("contact and onset did not commit together");
  closeTo(Math.hypot(hit.impulse.x, hit.impulse.y), 8);
  const trace = [];
  for (const [k, d, p, irradiance] of [
    [2, 1, 8, 8],
    [12, 2, 4, 1],
    [22, 3, 0, 0],
  ] as const) {
    if (k > 2) result(w.time.elapse(ms(100 / rate)));
    const reading = lamp.read()!;
    if (
      reading !== lamp.read() ||
      reading.when.value !== k ||
      reading.source !== lamp.id ||
      reading.intensity.unit !== "W/sr" ||
      reading.intensity.value !== p ||
      reading.irradiance.unit !== "W/m²"
    )
      throw Error("wrong measurement instant");
    closeTo(reading.distance, d);
    closeTo(reading.irradiance.value, irradiance);
    trace.push([frame().get(lamp.id), reading]);
  }
  if (reader.read().length || view.failure)
    throw Error("repeated flash or failed observer");
  // A veto discards the second solve. Restoring the initial snapshot
  // privately repeats the accepted first solve before retrying the hit.
  const recovery = refuse ? 2 : 0;
  if (cost.steps !== 22 + recovery || cost.restores !== Number(refuse))
    throw Error(
      `unexpected native work: ${cost.steps} steps, ${cost.restores} restores`,
    );
  const saved = lamp.read()!;
  result(w.set(state, { kind: "remove", id: lamp.id }));
  result(w.time.advance(1));
  if (lamp.read() !== undefined || reader.read().length)
    throw Error("retired lamp still live");
  result(w.dispose());
  if (
    saved.when.value !== 22 ||
    seen[0]?.intensity.value !== 8 ||
    flashes.read(event) !== hit
  )
    throw Error("lost stored evidence");
  return JSON.stringify(trace);
}
for (const reverse of [false, true]) {
  const clean = slide(reverse, false, 1);
  if (clean !== slide(reverse, true, 1) || clean !== slide(reverse, true, 0.5))
    throw Error("retry changed mounted light");
}

// Two equal impulses before either reader paints.
{
  const a = shoe(-3, 0),
    b = shoe(3, 0);
  const { w, fit, state } = scene([a, b, floor]);
  const left = fit(a, 1),
    right = fit(b, 1);
  const weak = fit(a, 9),
    wrong = fit(a, 1, b);
  const readers = [0, 1].map(() =>
    result(w.subscribe(left.owner, right.owner)),
  );
  result(w.time.advance(22));
  if (weak.read() || wrong.read()) throw Error("wrong trigger");
  const [first, second] = readers.map((c) => c.read());
  if (
    !first ||
    !second ||
    first.length !== 2 ||
    first.some((e, i) => e !== second[i])
  )
    throw Error("lost onset");
  const [x, y] = first;
  if (
    x?.kind !== "occurrence" ||
    y?.kind !== "occurrence" ||
    x.id === y.id ||
    x.origin === y.origin ||
    Math.abs(flashes.read(x)!.impulse.y) !==
      Math.abs(flashes.read(y)!.impulse.y)
  )
    throw Error("merged equal pulses");
  const held = right.read();
  result(w.set(state, { kind: "remove", id: left.id }));
  result(w.time.advance(1));
  if (left.read() || !held || right.read()?.source !== right.id)
    throw Error("wrong mount withdrawn");
  result(w.dispose());
}

// Normal support alone exceeds this threshold. Only a new hit may trigger.
for (const reverse of [false, true]) {
  const box = shoe(0, 0);
  const { w, frame, fit, cost } = scene(
    reverse ? [floor, box] : [box, floor],
    -10,
  );
  const striker = frame().member(box.id)!;
  const lamp = fit(box, 0.1, floor, floor);
  const pending = result(w.subscribe(lamp.owner));
  const presenter = result(w.subscribe(lamp.owner));
  result(w.time.advance(4));
  const hold = frame().contacts[0];
  if (hold?.kind !== "solved" || hold.began || Math.abs(hold.impulse.y) < 0.1)
    throw Error("missing support control");
  // Support forces change every step, but this mount stands still.
  for (const [when, power] of [
    [12, 4],
    [22, 0],
  ] as const) {
    const before = lamp.count();
    result(w.time.advance(when - 1 - w.time.tick.value));
    if (lamp.count() !== before) throw Error("polled a stationary lamp");
    result(w.time.advance(1));
    if (
      lamp.count() !== before + 1 ||
      lamp.read()?.when.value !== when ||
      lamp.read()?.intensity.value !== power
    )
      throw Error("missed scheduled reading");
  }
  result(w.time.advance(178));
  if (w.time.wake || !frame().get(striker)!.sleeping)
    throw Error("light prevented rest");
  const work = [cost.steps, lamp.count()];
  const [onset] = presenter.read();
  if (onset?.kind !== "occurrence" || onset.tick.value !== 2)
    throw Error("missing presentation cue");
  const opacity = (elapsedMs: number) => Math.max(0, 1 - elapsedMs / 200);
  if (
    opacity(0) !== 1 ||
    opacity(100) !== 0.5 ||
    opacity(200) !== 0 ||
    w.time.wake
  )
    throw Error("decoration affected physical time");
  const quiet = w.time.advance(360000);
  result(quiet);
  if (
    quiet.occurrences.length ||
    w.time.wake ||
    cost.steps !== work[0] ||
    lamp.count() !== work[1] ||
    pending.read().length !== 1
  )
    throw Error("support or unread onset kept running");
  result(w.dispose());
}
