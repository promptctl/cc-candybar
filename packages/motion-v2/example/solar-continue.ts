import { horizontalNewtons } from "./solar-report.js";
import {
  createTimedWorld,
  restore,
  type Assembly,
  type Advance,
  type Tick,
} from "@promptctl/candymotion";
import { result } from "./result.js";
import { aim } from "./solar-aim.js";
import { guidedBody } from "./solar-mechanics.js";
import { gust, inGust, lamp, windSpeed } from "./solar-pulse.js";
import { front, plate, population, select } from "./solar-surfaces.js";

function check(ok: boolean, what: string): asserts ok {
  if (!ok) throw new Error(what);
}

type Draft = Assembly<symbol, true>;
const version = "wind tunnel 1";
const step = { unit: "simulation ms", value: 1000 } as const;

// Emit a reading only when the velocity changes. Give each installation fresh mechanics.
function instrument(initial: number, resumable = true) {
  const body = guidedBody(initial);
  const motion: typeof body.motion = {
    initial,
    ...(resumable ? { continuation: "exact" } : {}),
    evolve(prior, input, interval) {
      const update = body.motion.evolve(prior, input, interval);
      if (update.kind === "lost state" || update.next === prior) return update;
      return { ...update, occurrences: [update.next] };
    },
  };
  return { ...body, motion };
}

function surfaces(reversed: boolean) {
  const storage = population(2);
  if (!reversed) storage.append([8, 5, 3, -1]);
  const selected = select(storage.append([3, -1, 0.5, -1]));
  if (reversed) storage.append([8, 5, 3, -1]);
  const flake = storage.surface.read(selected);
  storage.dispose();
  return { sheet: plate.read(front), flake };
}

function appointment(
  d: Draft,
  light: ReturnType<typeof aim<symbol>>,
  tick: Tick,
) {
  const [, sample] = light;
  return d.at(tick, "expose again", sample, () => tick);
}

interface Trial {
  readonly onPlate: boolean;
  readonly due: number;
  readonly geometry: "face" | "instance";
}
function start({ onPlate, geometry, due }: Trial) {
  const w = createTimedWorld(Symbol(), step);
  const { sheet, flake } = surfaces(false);
  const bodies = result(
    w.edit((d) => {
      const { air, speed } = gust(d);
      const a = inGust(d, sheet.at, speed, instrument(0));
      const b = inGust(d, flake.at, speed, instrument(6));
      return [
        air,
        a.port,
        b.port,
        a.speed,
        b.speed,
        a.impulse,
        b.impulse,
        a.wind,
        b.wind,
      ] as const;
    }),
  );
  const [, left, right] = bodies;
  const old = result(w.edit((d) => aim(d, sheet, lamp, w.time.tick, left)));
  const reader = result(w.subscribe(right, left));
  const first = w.time.elapse({ unit: "host ms", value: 1250 });
  result(first);
  const replacement = result(
    w.edit((d) => {
      for (const part of old) d.withdraw(part);
      const light = aim(
        d,
        geometry === "face" ? sheet : flake,
        lamp,
        w.time.tick,
        onPlate ? left : right,
      );
      return [
        ...light,
        appointment(d, light, { unit: "simulation tick", value: due }),
      ] as const;
    }),
  );
  const keys = [...bodies, ...replacement] as const;
  const saved = result(w.checkpoint({ version, guarantee: "exact" }, reader));
  return { w, keys, reader, saved, first };
}

type Experiment = ReturnType<typeof start>;

function names(keys: Experiment["keys"]) {
  const [
    air,
    left,
    right,
    v,
    u,
    kickA,
    kickB,
    dragA,
    dragB,
    surface,
    sample,
    load,
    law,
    valid,
    sender,
    request,
  ] = keys;
  return {
    air,
    left,
    right,
    v,
    u,
    kickA,
    kickB,
    dragA,
    dragB,
    surface,
    sample,
    load,
    law,
    valid,
    sender,
    request,
  };
}

// Only the saved identities and checkpoint enter this host. Install the flake first.
function reopen(
  saved: Experiment["saved"],
  keys: Experiment["keys"],
  resumable = true,
) {
  const { sheet, flake } = surfaces(true);
  return restore(saved, Symbol(), version, (d, pair) => {
    const { air, speed } = windSpeed(d);
    const b = inGust(d, flake.at, speed, instrument(-2));
    const a = inGust(d, sheet.at, speed, instrument(-1, resumable));
    const old = names(keys);
    const to = pair.route(old.sender).to;
    check(to === old.left || to === old.right, "unknown target");
    const light = aim(
      d,
      // Initial readings are placeholders. The saved sample supplies the geometry.
      sheet,
      lamp,
      { unit: "simulation tick", value: 0 },
      to === old.left ? a.port : b.port,
    );
    const [surface, sample, load, law, valid, sender] = light;
    return [
      pair(old.air, air),
      pair(old.left, a.port),
      pair(old.right, b.port),
      pair(old.v, a.speed),
      pair(old.u, b.speed),
      pair(old.kickA, a.impulse),
      pair(old.kickB, b.impulse),
      pair(old.dragA, a.wind),
      pair(old.dragB, b.wind),
      pair(old.surface, surface),
      pair(old.sample, sample),
      pair(old.load, load),
      pair(old.law, law),
      pair(old.valid, valid),
      pair(old.sender, sender),
      pair(
        old.request,
        appointment(d, light, pair.appointment(old.request).tick),
      ),
    ] as const;
  });
}

type Live = Pick<Experiment, "w" | "keys" | "reader">;

function continueRun(
  { w, keys, reader }: Live,
  { onPlate, geometry, due }: Trial,
  first: Advance,
  rate: number,
) {
  const { left, right, v, u, surface, load, sender, request } = names(keys);
  const target = onPlate ? left : right;
  const force = geometry === "face" ? 4 : 1;
  const late = result(w.subscribe(right, left));
  const prior = reader.read();
  check(
    prior.length === 2 &&
      prior[0]?.payload === 4 &&
      prior[1]?.payload === 6 &&
      prior[0].id === first.occurrences.find((e) => e.payload === 4)?.id &&
      prior[1].id === first.occurrences.find((e) => e.payload === 6)?.id &&
      !late.read().length,
    "unread history",
  );
  const view = result(w.inspect());
  const route = view.work.find((work) => work.owner === sender);
  check(
    route?.kind === "contribution" &&
      route.to === target &&
      result(w.read(surface)).at.x === (geometry === "face" ? 1 : 3) &&
      view.scheduled.some(
        (job) => job.owner === request && job.tick.value === due,
      ),
    "saved associations",
  );
  check(
    result(w.read(v)) === 6 &&
      result(w.read(u)) === 4 &&
      w.time.tick.value === 1 &&
      w.time.remainder.decimal === "250",
    "saved motion",
  );
  result(w.time.setRate(rate));
  function next(
    tick: number,
    plateSpeed: number,
    flakeSpeed: number,
    wind: number[],
    lit: boolean,
    events: number[],
  ) {
    const count = tick - w.time.tick.value;
    const wake = w.time.wake;
    check(
      wake?.tick.value === tick &&
        wake.delay.value === (1000 * count - 250) / rate,
      "next deadline",
    );
    const report = w.time.elapse({
      unit: "host ms",
      value: (1000 * count) / rate,
    });
    result(report);
    check(
      report.completed === count &&
        report.tick.value === tick &&
        result(w.read(v)) === plateSpeed &&
        result(w.read(u)) === flakeSpeed,
      "wrong speed at " + tick,
    );
    const rays = report.transfers.filter(
      (record) => record.source === "radiation",
    );
    const ray = rays[0];
    check(
      rays.length === Number(lit) &&
        (!lit ||
          (ray?.kind === "contribution" &&
            ray.to === target &&
            ray.origin.kind === "computed" &&
            ray.origin.owner === sender &&
            ray.interval.end.value === tick &&
            horizontalNewtons(ray.amount) === force &&
            result(w.read(load)).x.value === force)),
      "delivery",
    );
    const drag = report.transfers.filter((record) => record.source === "wind");
    const recipients = wind.length === 1 ? [target] : [left, right];
    check(
      report.transfers.length === wind.length + Number(lit) &&
        wind.every((expected, i) =>
          drag.some(
            (t) =>
              t.kind === "contribution" &&
              t.to === recipients[i] &&
              horizontalNewtons(t.amount) === expected,
          ),
        ),
      "wind at " + tick,
    );
    const batch = reader.read();
    const fresh = late.read();
    check(
      report.occurrences.length === events.length &&
        batch.map((e) => e.payload).join() === events.join() &&
        fresh.length === batch.length &&
        batch.every(
          (e, i) =>
            e.tick.value === tick &&
            e.id === fresh[i]?.id &&
            report.occurrences.some((event) => event.id === e.id),
        ),
      "velocity order at " + tick,
    );
  }
  const a = onPlate ? force : 0;
  const b = onPlate ? 0 : force;
  // If pressure cancels the flake's drag it stays at 4 m/s. There is
  // no velocity event for it, but drag must act again without the pulse.
  next(2, a, b, [-6, -4], true, b === 4 ? [a] : [b, a]);
  next(3, 0, 0, [-a, -b], false, [0]);
  next(4, 0, 0, [0], false, []);
  next(due, 0, 0, [], false, []);
  next(due + 1, a, b, [], true, [force]);
  next(due + 2, 0, 0, [-force], false, [0]);
  next(due + 3, 0, 0, [0], false, []);
  check(
    !w.time.wake && !w.needsCalculation && w.time.remainder.decimal === "250",
    "rest",
  );
}

// A guide can receive the load from either collector. The first two
// checkpoints have identical geometry, exposure time and velocities.
for (const trial of [
  { onPlate: true, geometry: "face", due: 5 },
  { onPlate: false, geometry: "face", due: 5 },
  { onPlate: false, geometry: "instance", due: 5 },
  { onPlate: false, geometry: "instance", due: 12 },
] as const) {
  const { onPlate, geometry, due } = trial;
  const experiment = start(trial);
  const { saved, keys, first } = experiment;
  continueRun(experiment, trial, first, 1);
  result(experiment.w.dispose());
  const prior = names(keys);
  const missing = reopen(saved, keys, false);
  check(
    !missing.accepted &&
      missing.cause === "continuation unavailable" &&
      missing.target === prior.left,
    "missing plate history",
  );
  const resumed = result(reopen(saved, keys));
  const peer = result(reopen(saved, keys));
  const { world: w, bindings } = resumed;
  const live = names(bindings);
  const stale = w.set(prior.sample, { unit: "simulation tick", value: 8 });
  check(
    !stale.accepted && stale.cause === "inactive reference",
    "original handle",
  );
  continueRun(
    { w, keys: bindings, reader: resumed.readers[0] },
    trial,
    first,
    0.5,
  );
  result(w.set(live.sample, { unit: "simulation tick", value: due + 3 }));
  const awake = w.time.advance(1);
  result(awake);
  check(
    awake.tick.value === due + 4 &&
      awake.transfers.length === 1 &&
      result(w.read(onPlate ? live.v : live.u)) ===
        (geometry === "face" ? 4 : 1),
    "new exposure",
  );
  check(
    peer.world.time.tick.value === 1 &&
      result(peer.world.read(names(peer.bindings).sample)).value === 1,
    "branches shared a clock or sample",
  );
  const order = onPlate ? [resumed, peer] : [peer, resumed];
  for (const { world, bindings: ids } of order) {
    const { surface, sample, load, law, valid, sender, request, v, u } =
      names(ids);
    const future = result(world.inspect()).scheduled.some(
      (job) => job.owner === request,
    );
    result(
      world.edit((d) => {
        if (future) d.withdraw(request);
        for (const member of [surface, sample, load, law, valid, sender])
          d.withdraw(member);
      }),
    );
    const coast = world.time.advance(1);
    result(coast);
    check(
      coast.transfers.length > 0 &&
        coast.transfers.every((t) => t.source === "wind") &&
        result(world.read(v)) === 0 &&
        result(world.read(u)) === 0,
      "wind did not survive withdrawal",
    );
    result(world.dispose());
  }
}
