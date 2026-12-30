import {
  accepted,
  createTimedWorld,
  current,
  measurements,
  overload,
  pointVelocity,
  worldPoint,
  type Interval,
  type Evolved,
} from "@promptctl/candymotion";
import {
  actuation,
  assembly,
  captureLoad,
  type AssemblyFrame,
  type Body,
  type loadRapier,
} from "@promptctl/candymotion/rapier";
import {
  anchor,
  check,
  failure,
  identities,
  load,
  measuredFork,
  near,
  present,
  q,
  take,
  worldPointAt,
} from "./measure.js";

export type Rapier = Awaited<ReturnType<typeof loadRapier>>;
export function box(
  id: symbol,
  x: number,
  y: number,
  halfWidth: number,
  halfHeight: number,
  motion: Body["motion"],
  angle = 0,
): Body {
  return {
    id,
    x,
    y,
    shape: { kind: "box", halfWidth, halfHeight },
    motion,
    angle,
    friction: 0.85,
  };
}
export const matter = (
  density: number,
  vx = 0,
  vy = 0,
  spin = 0,
): Body["motion"] => ({ kind: "dynamic", density, vx, vy, spin });
export const fixed = { kind: "fixed" } as const;

export function movingJoint(rapier: Rapier, kind: "fasten" | "pin") {
  const { fork, counts } = measuredFork(rapier);
  const world = createTimedWorld(Symbol(kind), q("simulation ms", 10));
  const keys = [Symbol("carriage"), Symbol("sign")] as const;
  const [body, force] = take(
    world.edit((d) =>
      assembly(d, fork, {
        solverIterations: 16,
        gravity: { x: 0, y: 0 },
        bodies: [
          box(keys[0], -0.55, -0.55, 0.5, 0.5, matter(1, 1)),
          box(keys[1], 0.55, 0.55, 0.5, 0.5, matter(1, 1)),
        ],
      }),
    ),
  );
  const read = () => take(world.read(body));
  const life = identities();
  take(world.time.advance(5));
  const a = present(read().member(keys[0]), "live carriage"),
    b = present(read().member(keys[1]), "live sign");
  life.name(a, "carriage");
  life.name(b, "sign");
  const poses = () =>
    [
      present(read().get(a), "carriage pose"),
      present(read().get(b), "sign pose"),
    ] as const;
  const moving = poses();
  near(moving[0].vx, 1, 1e-5, "pre-join translation");
  near(moving[0].x, -0.5, 1e-5, "already drifted");
  const ends = {
    key: Symbol("sign mount"),
    a: anchor(a, 0.55, 0.55),
    b: anchor(b, -0.55, -0.55),
    contacts: false,
  };
  take(
    world.set(
      body,
      kind === "pin" ? { ...ends, kind } : { ...ends, kind, angle: 0 },
    ),
  );
  const connection = present(read().connection(ends.key), "sign mount");
  life.name(connection.id, "sign mount");
  check(
    JSON.stringify(poses()) === JSON.stringify(moving),
    "join should preserve boundary poses",
  );
  take(
    world.edit((d) =>
      d.submit(
        force,
        "strike sign corner",
        load(b, "N s", 0, 2, worldPointAt(moving[1].x + 0.5, moving[1].y)),
        captureLoad,
      ),
    ),
  );
  const samples = [];
  let peakGap = 0;
  for (let n = 0; n < 10; n++) {
    take(world.time.advance(1));
    const [carriage, sign] = poses();
    const p = worldPoint(carriage, ends.a),
      s = worldPoint(sign, ends.b);
    peakGap = Math.max(peakGap, Math.hypot(p.x - s.x, p.y - s.y));
    samples.push({
      tick: world.time.tick.value,
      carriage,
      sign,
      relative: sign.angle - carriage.angle,
    });
  }
  const atRelease = poses();
  const relative = atRelease[1].angle - atRelease[0].angle;
  near(
    relative,
    kind === "pin" ? 0.56 : 0,
    kind === "pin" ? 0.08 : 0.001,
    "relative freedom",
  );
  check(peakGap < 0.0005, `moving anchor gap ${peakGap}`);
  const p0 = worldPoint(atRelease[1], ends.b),
    v0 = pointVelocity(atRelease[1], ends.b);
  take(world.set(body, { kind: "release", id: connection.id }));
  const released = poses();
  const p1 = worldPoint(released[1], ends.b),
    v1 = pointVelocity(released[1], ends.b);
  check(
    JSON.stringify([atRelease, p0, v0]) === JSON.stringify([released, p1, v1]),
    "release added a kick",
  );
  const stale = failure(
    world.set(body, { kind: "release", id: connection.id }),
  );
  take(world.dispose());
  return life.normalize({
    kind,
    moving,
    connection,
    samples,
    peakGap,
    release: { atRelease, released, p0, v0, stale },
    counts,
  });
}

export function neonStar(rapier: Rapier, refuse: boolean) {
  const { fork, counts } = measuredFork(rapier);
  const world = createTimedWorld(Symbol("neon star"), q("simulation ms", 10));
  const aKey = Symbol("cyan comet"),
    bKey = Symbol("amber comet");
  const [body, port] = take(
    world.edit((d) =>
      assembly(d, fork, {
        solverIterations: 16,
        gravity: { x: 0, y: 0 },
        bodies: [
          box(aKey, -0.53, 0, 0.5, 0.5, matter(1)),
          box(bKey, 0.53, 0, 0.5, 0.5, matter(1)),
        ],
      }),
    ),
  );
  const frame = () => take(world.read(body));
  const a = present(frame().member(aKey), "cyan half"),
    b = present(frame().member(bKey), "amber half");
  const seamKey = Symbol("neon star seam");
  take(
    world.set(body, {
      kind: "fasten",
      key: seamKey,
      a: anchor(a, 0.53, 0),
      b: anchor(b, -0.53, 0),
      contacts: false,
      angle: 0,
    }),
  );
  const seam = present(frame().connection(seamKey), "neon seam");
  const jet = actuation(load(b, "N", 12, 0, worldPointAt(0.53, 0)), seam);
  const actuator = Symbol("amber jet");
  const gate = take(world.install({ id: Symbol(), initial: !refuse }));
  const format = measurements(
    (record: { failure: ReturnType<typeof overload>; joined: boolean }) =>
      record,
  );
  let attempts = 0;
  const inputs = {
    solved: current(body, (f) => f, Object.is),
    gate: accepted(gate),
  };
  const [chronicle] = take(
    world.edit(
      (d) =>
        [
          d.transform<
            boolean,
            readonly [AssemblyFrame, boolean],
            undefined,
            readonly ["solved", "gate"],
            typeof inputs,
            undefined,
            string
          >(
            {
              initial: false,
              evolve(
                done,
                [next, allowed]: readonly [AssemblyFrame, boolean],
                interval: Interval,
              ): Evolved<boolean, undefined, string> {
                if (done || !next.applied(jet))
                  return { next: done, output: undefined, needs: [] };
                check(
                  !next.connection(seamKey) &&
                    next.participated(a) &&
                    next.participated(b),
                  "both halves solve before opening",
                );
                attempts++;
                if (!allowed)
                  throw new Error("star reader refused the opened seam");
                const failed = present(
                  overload(
                    {
                      connection: seam.id,
                      axis: { frame: "world", x: 1, y: 0 },
                    },
                    { actuator, force: jet.force },
                    interval,
                    (pull) => pull.value > 10,
                  ),
                  "named seam overload",
                );
                return {
                  next: true,
                  output: undefined,
                  needs: [],
                  occurrences: [
                    format.at(interval.step, "neon seam opened", {
                      failure: failed,
                      joined: true,
                    }),
                  ],
                };
              },
            },
            ["solved", "gate"],
            inputs,
            (next, allowed) => [next, allowed] as const,
            () => undefined,
          ),
        ] as const,
    ),
  );
  const reader = take(world.subscribe(chronicle));
  const pose = () =>
    [
      present(frame().get(a), "cyan pose"),
      present(frame().get(b), "amber pose"),
    ] as const;
  take(world.time.advance(1));
  const previous = pose();
  const priorX = previous.map((p) => p.vx);
  take(
    world.edit((d) => {
      d.submit(
        port,
        "cyan jet",
        load(a, "N", -8, 0, worldPointAt(-0.53, 0)),
        captureLoad,
      );
      return d.submit(port, "amber jet", jet, captureLoad);
    }),
  );
  let paid = world.time.elapse(q("host ms", 10));
  let refused;
  if (refuse) {
    refused = {
      reason: failure(paid),
      attempts,
      backlog: world.time.backlog,
      tick: paid.tick.value,
    };
    check(
      frame().connection(seamKey)?.id === seam.id && world.time.backlog === 1,
      "seam must survive refusal",
    );
    check(
      pose().every((p, i) => p.vx === priorX[i]),
      "refused star leaked jet",
    );
    check(reader.read().length === 0, "refused star leaked fact");
    take(world.set(gate, true));
    paid = world.time.elapse(q("host ms", 0));
  }
  take(paid);
  const loaded = pose();
  for (const p of loaded) near(p.vx, 0.02, 0.0001, "loaded seam velocity");
  check(
    !frame().connection(seamKey) &&
      paid.transfers.length === 2 &&
      paid.occurrences.length === 1,
    "one accepted seam failure",
  );
  const missed = reader.read();
  const event = present(
    missed.find((e) => e.kind === "occurrence"),
    "seam retained event",
  );
  check(reader.read().length === 0, "seam event delivered twice");
  take(
    world.edit((d) => {
      d.submit(
        port,
        "cyan departure",
        load(a, "N s", -2, 0, worldPointAt(loaded[0].x, loaded[0].y)),
        captureLoad,
      );
      return d.submit(
        port,
        "amber departure",
        load(b, "N s", 2, 0, worldPointAt(loaded[1].x, loaded[1].y)),
        captureLoad,
      );
    }),
  );
  const paths = [];
  for (let i = 0; i < 45; i++) {
    take(world.time.advance(1));
    const [cyan, amber] = pose();
    if (i === 0) {
      near(cyan.vx, -1.98, 0.0001, "cyan free velocity");
      near(amber.vx, 2.02, 0.0001, "amber free velocity");
    }
    paths.push({ tick: world.time.tick.value, cyan, amber });
  }
  const life = identities();
  life.name(a, "cyan comet");
  life.name(b, "amber comet");
  life.name(seam.id, "neon star seam");
  life.name(port, "star assembly receiver");
  const result = {
    previous,
    seam,
    loaded,
    paths,
    overload: format.read(event),
    refused,
    counts,
    transfers: paid.transfers.map(life.receipt),
    noTrails: paths.map(({ tick, cyan, amber }) => ({
      tick,
      points: [worldPointAt(cyan.x, cyan.y), worldPointAt(amber.x, amber.y)],
    })),
  };
  take(world.dispose());
  return {
    result: life.normalize(result),
    trajectories: paths.map(({ tick, cyan, amber }) => ({ tick, cyan, amber })),
  };
}

export function sleepingWork(rapier: Rapier, unrelated: 0 | 32 | 64) {
  const { counts, fork } = measuredFork(rapier);
  const world = createTimedWorld(
    Symbol("resting work control"),
    q("simulation ms", 10),
  );
  const focusKey = Symbol("struck sleeper"),
    floor = Symbol("floor");
  const remote = Array.from({ length: unrelated }, (_, i) =>
    Symbol(`unrelated sleeper ${i + 1}`),
  );
  const [poses, port] = take(
    world.edit((d) =>
      assembly(d, fork, {
        gravity: { x: 0, y: -9.81 },
        bodies: [
          box(floor, 0, -0.4, 210, 0.4, fixed),
          box(focusKey, 0, 0.5, 0.5, 0.5, matter(1)),
          ...remote.map((id, i) =>
            box(id, 3 * (i + 1), 0.5, 0.5, 0.5, matter(1)),
          ),
        ],
      }),
    ),
  );
  const state = () => take(world.read(poses));
  const focus = present(state().member(focusKey), "struck sleeper");
  const spectators = remote.map((key) =>
    present(state().member(key), "unrelated sleeper"),
  );
  take(world.time.advance(300));
  check(
    !world.time.wake && spectators.every((id) => state().get(id)?.sleeping),
    "unrelated bodies should sleep",
  );
  const baseline = { ...counts };
  const seen: [number[], number[]] = [[], []];
  const consumers = seen.map((log) =>
    take(
      world.watch(
        [accepted(poses, (f) => f.get(focus)?.vy)],
        (value) => value,
        (sample) => {
          if (sample.result !== undefined) log.push(sample.result);
        },
      ),
    ),
  );
  take(world.time.advance(10));
  const quiet = { ...counts };
  check(
    quiet.advances === baseline.advances,
    "readers triggered an at-rest step",
  );

  let idlePolls = 0;
  const [poll] = take(
    world.edit(
      (d) =>
        [
          d.onInterval(() => {
            idlePolls++;
            return {
              needs: [{ kind: "advance", cause: "positive idle-poll control" }],
            };
          }),
        ] as const,
    ),
  );
  take(world.time.advance(10));
  take(world.withdraw(poll));
  check(
    idlePolls === 10 && counts.advances === baseline.advances,
    "idle poll positive control",
  );
  check(!world.time.wake, "withdrawing the poll should quiet the clock");

  const p = present(state().get(focus), "focus pose");
  take(
    world.edit((d) =>
      d.submit(
        port,
        "single changed input",
        load(focus, "N s", 0, 1.2, worldPointAt(p.x, p.y)),
        captureLoad,
      ),
    ),
  );
  take(world.time.advance(1));
  const first = present(state().get(focus), "woken pose");
  near(first.vy, 1.2 - 0.0981, 0.02, "one strike with unrelated sleepers");
  check(
    spectators.every((id) => state().get(id)?.sleeping),
    "strike woke an unrelated body",
  );
  check(
    counts.advances === baseline.advances + 1 &&
      seen.every((log) => log.length === 2 && log.at(-1) === first.vy),
    "one solve must serve two real consumers",
  );
  for (const reader of consumers) reader.unsubscribe();
  take(world.dispose());
  return {
    unrelated,
    setupAndSettlement: baseline,
    quiet,
    idlePolls,
    afterStrike: counts,
    observedVY: seen,
  };
}
