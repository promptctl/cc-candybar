import {
  createTimedWorld,
  type Outcome,
  type Reading,
  type Receiving,
} from "@promptctl/candymotion";
import { aim } from "./solar-aim.js";
import { inWind, guidedBody, type Load, type Wind } from "./solar-mechanics.js";
import { front, plate, population, select } from "./solar-surfaces.js";
import { sunlight } from "./sunshine.js";

function ok<T>(outcome: Outcome<T>) {
  if (!outcome.accepted) throw new Error(outcome.cause);
  return outcome.result;
}
function check(ok: boolean, what: string) {
  if (!ok) throw new Error(what);
}

type Pair = readonly [plate: number, flake: number];
function trial(
  ms: number,
  [firstStep, beforeSwitch, afterSwitch, windOnly]: readonly [
    Pair,
    Pair,
    Pair,
    Pair,
  ],
) {
  const scope = Symbol("wind tunnel");
  const step = { unit: "simulation ms", value: ms } as const;
  const w = createTimedWorld(scope, step);
  const air: Wind = { sample: () => ({ unit: "m/s", value: 4 }) };
  const sheet = plate.read(front);
  const flakes = population(2);
  flakes.append([10, 2, 3, -1]);
  const selected = select(flakes.append([3, -1, 0.5, -1]));
  const flake = flakes.surface.read(selected);
  const [left, right, v, u] = ok(
    w.edit((d) => {
      const a = inWind(d, sheet.at, air, guidedBody(0));
      const b = inWind(d, flake.at, air, guidedBody(6));
      return [a.port, b.port, a.speed, b.speed] as const;
    }),
  );

  function speeds(a: number, b: number) {
    check(ok(w.read(v)) === a && ok(w.read(u)) === b, "unexpected motion");
  }
  function illuminate(
    recipient: Receiving<typeof scope, Load>,
    load: Reading<typeof scope, Load>,
    force: number,
  ) {
    const result = w.time.advance(1);
    ok(result);
    const rays = result.transfers.filter((t) => t.source === "radiation");
    const [ray] = rays;
    check(
      rays.length === 1 &&
        ray?.kind === "contribution" &&
        ray.to === recipient &&
        ray.origin.kind === "computed" &&
        ray.from === undefined,
      "pressure delivered to wrong body",
    );
    check(ok(w.read(load)).x.value === force, "pressure magnitude");
  }

  const old = ok(w.edit((d) => aim(d, sheet, sunlight, w.time.tick, left)));
  const [oldSurface, time, oldLoad, law, , sender] = old;
  illuminate(left, oldLoad, 8);
  speeds(...firstStep);
  const held = w.read(oldLoad);
  const first = ok(held);
  ok(w.set(time, 1));
  function pending() {
    const view = ok(w.inspect());
    const link = view.work.find((item) => item.owner === sender);
    const job = view.work.find((item) => item.owner === law);
    check(
      link?.kind === "contribution" &&
        link.to === left &&
        job?.trigger?.kind === "input" &&
        job.trigger.endpoint === time &&
        view.wake?.tick.value === 2,
      "lost pending exposure",
    );
  }
  pending();

  function replace() {
    return w.edit((d) => {
      for (const member of old) d.withdraw(member);
      return aim(
        d,
        flakes.surface.read(selected),
        sunlight,
        w.time.tick,
        right,
      );
    });
  }
  flakes.update(selected, [3, -1, -0.5, -1]);
  const before = w.revision;
  const incompatible = replace();
  check(
    !incompatible.accepted &&
      incompatible.cause === "incompatible endpoint" &&
      incompatible.role === "surface" &&
      w.revision === before,
    "accepted negative area",
  );
  pending();
  speeds(...firstStep);
  illuminate(left, oldLoad, 10);
  speeds(...beforeSwitch);

  flakes.update(selected, [3, -1, 0.5, -1]);
  const previous = w.revision;
  const next = ok(replace());
  const [surface, , load, , , replacement] = next;
  check(
    w.revision === previous + 1 && w.time.tick.value === 2,
    "non-atomic replacement",
  );
  speeds(...beforeSwitch);
  const graph = ok(w.inspect());
  const route = graph.work.find((item) => item.owner === replacement);
  check(
    route?.kind === "contribution" &&
      route.to === right &&
      !graph.members.some((entry) => old.some((ref) => ref === entry.id)),
    "stale pressure bindings",
  );

  // The accepted sample stands on its own after the provider reuses the slot.
  flakes.retire(selected);
  const other = select(flakes.append([9, 8, -2, -1]));
  const invalid = w.set(surface, flakes.surface.read(other));
  check(
    !invalid.accepted &&
      invalid.cause === "incompatible endpoint" &&
      invalid.role === "surface" &&
      w.revision === previous + 1,
    "lost live area requirement",
  );
  flakes.dispose();

  const peer = createTimedWorld(scope, step);
  const foreign = ok(peer.install({ id: Symbol(), initial: sheet }, (s) => s));
  const revision = w.revision;
  for (const stale of [oldSurface, foreign]) {
    const failed = w.set(stale, sheet);
    check(
      !failed.accepted &&
        failed.cause === "inactive reference" &&
        w.revision === revision,
      "stale edit",
    );
  }
  check(ok(w.read(surface)).at.x === 3, "successor overwritten");
  illuminate(right, load, 1.5);
  speeds(...afterSwitch);
  check(ok(w.read(load)).at.y === -1, "load not on selected flake");

  ok(
    w.edit((d) => {
      for (const member of next) d.withdraw(member);
    }),
  );
  const tail = w.time.advance(1);
  ok(tail);
  speeds(...windOnly);
  check(
    tail.transfers.length > 0 &&
      tail.transfers.every((t) => t.source === "wind"),
    "wind lost",
  );
  ok(peer.dispose());
  ok(w.dispose());
  check(
    held.tick.value === 1 &&
      first.at.x === 1 &&
      first.at.y === 2 &&
      first.x.value === 8,
    "lost reading",
  );
}
trial(1000, [
  [12, 4],
  [14, 4],
  [4, 5.5],
  [4, 4],
]);
// With a half-second step the drag removes only half the incoming velocity.
trial(500, [
  [6, 5],
  [10, 4.5],
  [7, 5],
  [5.5, 4.5],
]);
