import {
  accepted,
  beginFront,
  bonded,
  captureStockBirth,
  createTimedWorld,
  current,
  damageHistory,
  damageTap,
  firstEncounter,
  plateFrame,
  proposeDamage,
  regionId,
  skipContribution,
  stockedFlight,
  whole,
  worldPoint,
  type DamageHistory,
  type Elapsed,
  type Flight,
  type Launch,
  type MaterialFront,
  type StockBirth,
  type Tick,
} from "@promptctl/candymotion";
import {
  actuation,
  assemblyWithStock,
  bodyPointVelocity,
  captureLoad,
  captureReception,
  offerStockToGrains,
  onCarrier,
  reception,
  separating,
  type Actuation,
  type AssemblyFrame,
  type Body,
  type BodyId,
  type InertialBox,
  type StockAllocation,
} from "@promptctl/candymotion/rapier";
import {
  elapsed,
  failure,
  frontTime,
  grid,
  load,
  localAt,
  measuredFork,
  monitoredRows,
  present,
  pressRoute,
  q,
  rectangle,
  sliding,
  stock,
  take,
  tick,
  velocity,
  worldAt,
  type Fork,
  type StockKind,
  type XY,
} from "./parts.js";

export interface PressOptions {
  readonly stock: StockKind;
  readonly front: "fast" | "slow" | "edited";
  readonly refuseFirstPickup?: boolean;
}
export interface PressOperation {
  readonly accepted: boolean;
  readonly reason?: string;
}
interface NamedPoint extends XY {
  readonly name: string;
}
interface PressBody extends NamedPoint {
  readonly life: string;
  readonly angle: number;
  readonly vx: number;
  readonly vy: number;
  readonly spin: number;
  readonly sleeping: boolean;
  readonly massKg?: number;
  readonly contours: ReadonlyArray<readonly XY[]>;
}
interface PressGrain extends NamedPoint {
  readonly life: string;
  readonly vx: number;
  readonly vy: number;
}
export interface PressScene {
  readonly tick: number;
  readonly revision: number;
  readonly backlog: number;
  readonly nativeSteps: number;
  readonly bodies: readonly PressBody[];
  readonly grains: readonly PressGrain[];
  readonly marks: readonly NamedPoint[];
  readonly front: {
    readonly travelledMm: number;
    readonly dueMs?: number;
    readonly openedMs?: number;
    readonly routeMm: readonly XY[];
  };
  readonly pickup: "waiting" | "caught" | "missed";
  readonly witnessMs?: number;
  readonly collectorMassKg: number;
  readonly damage: number;
  readonly strikeTarget: string | undefined;
}
interface StudyCosts {
  readonly sleepers?: number;
  readonly rows?: number;
  readonly activeRows?: number;
  readonly pickupImpulse?: number;
}
interface IntervalReading {
  readonly tick: number;
  readonly revision: number;
  readonly sources: readonly string[];
  readonly evaluated: number;
}
export interface PressStudy {
  read(): PressScene;
  history(): readonly PressScene[];
  receipts(): readonly IntervalReading[];
  elapse(time: Elapsed): PressOperation;
  setRate(rate: number): PressOperation;
  retry(): PressOperation;
  strike(): PressOperation;
  dispose(): void;
  readonly rate: number;
  readonly wake: { readonly tick: Tick; readonly delay: Elapsed } | undefined;
  readonly work: () => Record<string, number>;
  readonly referenceScan: () => number;
  readonly takeWear: () => readonly number[];
}
interface TapOrder {
  readonly end: number;
  readonly act: Actuation;
  readonly history: DamageHistory;
}
interface PressCue {
  readonly when: () => number | undefined;
  readonly perform: (at: number) => void;
}
interface RawScene {
  readonly rigid: AssemblyFrame;
  readonly population: Flight;
  readonly wear: DamageHistory;
  readonly front: MaterialFront;
  readonly allocation: StockAllocation<symbol> | null;
}
const yes = { accepted: true } as const;
const pickupTick = 15;
const pickupStartMs = pickupTick * grid.value;
const small = { kind: "box", halfWidth: 0.01, halfHeight: 0.01 } as const;
const cup = { kind: "box", halfWidth: 0.05, halfHeight: 0.25 } as const;
const shoe = { kind: "box", halfWidth: 0.025, halfHeight: 0.018 } as const;
const geometryOf = (box: typeof small | typeof cup | typeof shoe) => [
  rectangle(
    -box.halfWidth,
    -box.halfHeight,
    2 * box.halfWidth,
    2 * box.halfHeight,
  ),
];
const keep = <T>(value: T) => value;
function acceptedProjection<S, R>(project: (sample: S) => R) {
  let retained: { sample: S; reading: R } | undefined;
  return (sample: S) => {
    if (!retained || !Object.is(retained.sample, sample))
      retained = { sample, reading: project(sample) };
    return retained.reading;
  };
}
const freezePoints = <T extends XY>(points: readonly T[]) =>
  Object.freeze(points.map((point) => Object.freeze(point)));
const stopped = (reason: string): PressOperation => ({
  accepted: false,
  reason,
});

export function createPress(
  native: Fork,
  options: PressOptions,
  costs: StudyCosts = {},
): PressStudy {
  const w = createTimedWorld<symbol>(Symbol("lantern press"), grid);
  const { fork, work: nativeWork } = measuredFork(native);
  const { rows, work: rowWork } = monitoredRows(options.stock);
  const { route, routeMm: authoredRoute, railMarks } = pressRoute();
  const routeMm = freezePoints(authoredRoute);
  const { region, cut, left, right, metresPerUnit, density, mark, outlines } =
    stock(options.stock);
  const offset =
    options.stock === "offset" ? { x: 3.5, y: -2 } : { x: 0, y: 0 };
  const printedRail = freezePoints(
    railMarks.map(({ name, x, y }) => ({
      name,
      x: x + offset.x,
      y: y + offset.y,
    })),
  );
  const scope: symbol = Symbol("luminous grains");
  const stencilKey = Symbol("stencil"),
    pickupKey = Symbol("pickup"),
    supportKey = Symbol("support"),
    collectorKey = Symbol("collector"),
    sheetKey = Symbol("spent stock"),
    braceKey = Symbol("brace");
  const mounting = Symbol("stencil mount"),
    handoff = Symbol("pickup clamp"),
    adhesive = Symbol("adhesive");
  const paperA = regionId(),
    paperB = regionId();
  const seam = bonded(
    [paperA, paperB],
    [{ key: adhesive, a: paperA, b: paperB }],
  ).bonds[0]!;
  const initialDamage = damageHistory(seam.id);
  const initialFront = beginFront(
    route,
    frontTime(0),
    q("mm/s", options.front === "slow" ? 50 : 100),
  );
  const box = (
    id: symbol,
    x: number,
    y: number,
    vx: number,
    shape: InertialBox["shape"] = small,
    angle = 0,
    spin = 0,
  ): InertialBox => ({
    id,
    x: x + offset.x,
    y: y + offset.y,
    angle,
    sensor: true,
    shape,
    motion: {
      kind: "dynamic with mass",
      vx,
      spin,
      massProperties: { mass: 1, inertia: 0.25 },
    },
  });
  const sheet: Body = {
    id: sheetKey,
    x: -0.8 + offset.x,
    y: 0.65 + offset.y,
    angle: 0.18,
    sensor: true,
    shape: { kind: "plate", region, metresPerUnit },
    motion: { kind: "dynamic", density, vx: 1.25, spin: 0.8 },
  };
  const bodies = [
    box(stencilKey, -1.86, 0, 12),
    box(pickupKey, -0.3, 0, 2),
    box(supportKey, -1.86, -0.5, 12, shoe),
    box(collectorKey, 0.8, 0.18, 0, cup),
    sheet,
    box(braceKey, -0.8, 0.65, 1.25, shoe, 0.18, 0.8),
  ];
  for (let i = 0; i < (costs.sleepers ?? 0); ++i)
    bodies.push(box(Symbol("distant stock"), 50 + i * 2, 55, 0, shoe));
  const [
    rigid,
    loads,
    receptions,
    ,
    departure,
    grains,
    ,
    ,
    credit,
    tap,
    wear,
    front,
    allocation,
    wearEvents,
  ] = take(
    w.edit((d) => {
      const mechanics = assemblyWithStock(d, fork, {
        gravity: { x: 0, y: 0 },
        solverIterations: 4,
        bodies,
      });
      const grainOwner = stockedFlight(d, scope, sliding, rows, q("kg", 0.5));
      const order = d.install<TapOrder | null>(
        { id: Symbol("wear tap"), initial: null },
        keep,
      );
      const wear = d.install<DamageHistory>(
        { id: Symbol("accepted wear"), initial: initialDamage },
        keep,
      );
      const front = d.install<MaterialFront>(
        { id: Symbol("release front"), initial: initialFront },
        keep,
      );
      const stockRecord = d.install<StockAllocation<symbol> | null>(
        { id: Symbol("material account"), initial: null },
        keep,
      );
      const events = d.evolve(
        [whole(wear, Object.is)],
        {
          initial: initialDamage,
          capture: keep,
          evolve(
            previous,
            [selected, solved]: readonly [TapOrder | null, AssemblyFrame],
            interval,
          ) {
            const next =
              selected?.end === interval.end.value &&
              solved.applied(selected.act)
                ? selected.history
                : previous;
            return {
              next,
              output: [next],
              needs: [],
              occurrences: !previous.opened && next.opened ? [next.damage] : [],
            };
          },
        },
        ["tap", "solve"],
        {
          tap: accepted(order, keep, Object.is),
          solve: current(mechanics[0], keep, Object.is),
        },
        (tap, solve) => [tap, solve] as const,
      );
      return [
        ...mechanics,
        ...grainOwner,
        order,
        wear,
        front,
        stockRecord,
        events,
      ] as const;
    }),
  );
  const nativeFrame = () => take(w.read(rigid));
  const member = (key: symbol) =>
    present(nativeFrame().member(key), "missing press body");
  const stencil = member(stencilKey),
    pickup = member(pickupKey),
    support = member(supportKey),
    collector = member(collectorKey),
    sheetId = member(sheetKey),
    brace = member(braceKey);
  const split = onCarrier(sheetId, cut);
  const leftKey = split.key(left.id),
    rightKey = split.key(right.id);
  const roster = [
    { key: stencilKey, name: "Stencil", contours: geometryOf(small) },
    { key: pickupKey, name: "Pickup", contours: geometryOf(small) },
    { key: supportKey, name: "Support", contours: geometryOf(shoe) },
    { key: collectorKey, name: "Collector", contours: geometryOf(cup) },
    { key: sheetKey, name: "Spent sheet", contours: outlines(region) },
    { key: braceKey, name: "Brace", contours: geometryOf(shoe) },
    { key: leftKey, name: "Kept sheet", contours: outlines(left.region) },
    { key: rightKey, name: "Awarded stock", contours: outlines(right.region) },
  ].map(({ contours, ...part }) => ({
    ...part,
    contours: Object.freeze(contours.map(freezePoints)),
  }));
  take(
    w.set(rigid, {
      kind: "fasten",
      key: mounting,
      a: localAt(stencil),
      b: localAt(support, 0, 0.5),
      angle: 0,
      contacts: false,
    }),
  );
  take(
    w.set(rigid, {
      kind: "fasten",
      key: adhesive,
      a: localAt(sheetId),
      b: localAt(brace),
      angle: 0,
      contacts: false,
    }),
  );
  const supplies: Launch[] = [
    {
      number: 90,
      at: worldAt(-0.8 + offset.x, 0.65 + offset.y),
      velocity: { frame: "world", xPerSecond: 0.38, yPerSecond: 0 },
    },
  ];
  for (let i = 0; i < (costs.rows ?? 0); ++i)
    supplies.push({
      number: 1000 + i,
      at:
        i < (costs.activeRows ?? 0)
          ? worldAt(-0.5 + i / 100, 0.75)
          : worldAt(80 + i, 82),
      velocity: {
        frame: "world",
        xPerSecond: i < (costs.activeRows ?? 0) ? 0.6 : 0,
        yPerSecond: 0,
      },
    });
  take(w.set(grains, { kind: "emit", grains: supplies }));
  const unseenWear = take(w.subscribe(wearEvents));
  const request = reception({
    parcel: stencil,
    pickup,
    action: { kind: "latch", key: handoff, contacts: false },
  });
  const collect = reception({
    parcel: stencil,
    pickup: collector,
    action: { kind: "collect" },
  });
  const collectorMark = localAt(collector);
  const generations = new Map<symbol, string>();
  const lifetime = (id: symbol, name: string) => {
    let key = generations.get(id);
    if (key === undefined) {
      key = `${name} ${generations.size + 1}`;
      generations.set(id, key);
    }
    return key;
  };
  let catchTime: number | undefined,
    geometricTime: number | undefined,
    opening: number | undefined;
  let sensorQueries = 0;
  let catchVeto: { remove(): void } | undefined;
  let refusal: string | undefined;
  let braking: number | undefined = 35;
  let closed = false;
  let raw: RawScene = {
    rigid: nativeFrame(),
    population: take(w.read(grains)),
    wear: take(w.read(wear)),
    front: take(w.read(front)),
    allocation: null,
  };
  const frames: PressScene[] = [];
  const transfers = new Map<number, IntervalReading & { sources: string[] }>();
  let pending: { tick: number; revision: number; advances: number } | undefined;

  const strikeId = (f: AssemblyFrame) =>
    f.canReceive(stencil) ? stencil : collector;
  const pictureRigid = acceptedProjection((f: AssemblyFrame) => {
    const bodies = roster.flatMap(({ key, name, contours }) => {
      const id = f.member(key);
      const pose = id && f.get(id);
      if (!pose) return [];
      return [
        Object.freeze({
          name,
          life: lifetime(pose.id, name),
          x: pose.x,
          y: pose.y,
          angle: pose.angle,
          vx: pose.vx,
          vy: pose.vy,
          spin: pose.spin,
          sleeping: pose.sleeping,
          massKg: pose.mass?.mass,
          contours,
        }),
      ];
    });
    const marks = printedRail.slice();
    const markBody = f.get(sheetId) ?? f.get(f.member(leftKey) ?? sheetId);
    if (markBody) {
      const authored = f.canReceive(sheetId) ? region : left.region;
      const { x, y } = worldPoint(
        markBody,
        plateFrame(authored, metresPerUnit).on(markBody.id, mark),
      );
      marks.push(Object.freeze({ x, y, name: "Retained registration" }));
    }
    const target = generations.get(strikeId(f));
    return {
      bodies: Object.freeze(bodies),
      marks: Object.freeze(marks),
      caught: f.connection(handoff) !== undefined,
      collectorMassKg: f.get(collector)?.mass?.mass ?? 0,
      strikeTarget: bodies.find(({ life }) => life === target)?.life,
    };
  });
  const pictureGrains = acceptedProjection((f: Flight) =>
    Object.freeze(
      [90, 101, 102].flatMap((num) => {
        const id = f.member(num);
        const position = id && f.get(id);
        const speed = id && f.velocity(id);
        if (!id || !position || !speed) return [];
        const name = num === 90 ? "Loose grain" : `Awarded grain ${num - 100}`;
        return [
          Object.freeze({
            name,
            life: lifetime(id, name),
            x: position.x,
            y: position.y,
            vx: speed.xPerSecond,
            vy: speed.yPerSecond,
          }),
        ];
      }),
    ),
  );
  function reading(
    at: number,
    revision: number,
    backlog: number,
    nativeSteps: number,
  ): PressScene {
    const { bodies, marks, caught, collectorMassKg, strikeTarget } =
      pictureRigid(raw.rigid);
    const pickupAccepted = at > pickupTick;
    return Object.freeze({
      tick: at,
      revision,
      backlog,
      nativeSteps,
      bodies,
      grains: pictureGrains(raw.population),
      marks,
      front: Object.freeze({
        travelledMm: raw.front.progress(frontTime(at)).value,
        dueMs: (raw.front.due(grid)?.value ?? 0) * grid.value,
        openedMs: opening,
        routeMm,
      }),
      pickup: pickupAccepted ? (caught ? "caught" : "missed") : "waiting",
      witnessMs: pickupAccepted ? (catchTime ?? geometricTime) : undefined,
      collectorMassKg,
      damage: raw.wear.damage,
      strikeTarget,
    });
  }
  function retainSignals(at: number) {
    const latch = raw.rigid.reception(request);
    if (latch?.kind === "latched")
      catchTime = pickupStartMs + latch.witness.time.value;
    if (opening === undefined && !raw.rigid.connection(mounting))
      opening = at * grid.value;
  }
  function finishReading() {
    if (!pending) return;
    const stamp = pending;
    pending = undefined;
    retainSignals(stamp.tick);
    frames.push(reading(stamp.tick, stamp.revision, 0, stamp.advances));
  }
  const trace = take(
    w.trace([], (change) => {
      finishReading();
      if (change.cause.kind !== "interval") return;
      const at = change.cause.interval.end.value;
      pending = {
        tick: at,
        revision: change.revision,
        advances: nativeWork.steps,
      };
      transfers.set(at, {
        tick: at,
        revision: change.revision,
        sources: [],
        evaluated: change.evaluated.length,
      });
    }),
  );
  const watch = take(
    w.watch(
      [
        accepted(rigid, keep, Object.is),
        accepted(grains, keep, Object.is),
        accepted(wear, keep, Object.is),
        accepted(front, keep, Object.is),
        accepted(allocation, keep, Object.is),
      ],
      (rigid, population, wear, front, allocation): RawScene => ({
        rigid,
        population,
        wear,
        front,
        allocation,
      }),
      ({ result, revision, tick }) => {
        raw = result;
        retainSignals(tick.value);
        if (pending?.revision === revision) finishReading();
      },
    ),
  );
  frames.push(reading(0, w.revision, 0, nativeWork.steps));

  function pressTap(at: number) {
    const before = take(w.read(wear));
    const nominated = damageTap(seam.id, q("N", 6));
    const history = present(
      proposeDamage(before, nominated, (current, force) => {
        const damage = current + force.value / 10;
        return { damage, opens: damage > 1 };
      }),
      "expected a fresh press tap",
    );
    const endpoint = nativeFrame().connection(adhesive);
    const act = actuation(
      load(sheetId, "N", 6, 0, localAt(sheetId)),
      history.opened ? endpoint : undefined,
    );
    take(
      w.edit((d) => {
        d.set(tap, { end: at + 1, act, history });
        d.submit(loads, "Measured adhesive tap", act, captureLoad);
      }),
    );
  }
  function releaseSupport() {
    const link = present(
      nativeFrame().connection(mounting),
      "missing travelling mount",
    );
    const act = actuation(load(stencil, "N", 0, 0, localAt(stencil)), link);
    take(
      w.edit((d) =>
        d.submit(
          loads,
          "The front opens the travelling mount",
          act,
          captureLoad,
        ),
      ),
    );
  }
  function pickupPass() {
    const f = nativeFrame();
    const moving = (id: BodyId) => {
      const pose = present(f.get(id), "missing pickup endpoint");
      return {
        id,
        shape: small,
        at: worldAt(pose.x, pose.y),
        velocity: velocity(pose),
      };
    };
    sensorQueries++;
    const encounter = firstEncounter(moving(stencil), moving(pickup), grid);
    if (encounter?.kind === "entry")
      geometricTime = pickupStartMs + encounter.time.value;
    if (f.connection(mounting) || encounter?.kind !== "entry") return;
    if (options.refuseFirstPickup) {
      const veto = take(
        w.connect(
          [
            {
              role: "retained pickup",
              accepts: (next: AssemblyFrame) =>
                next.reception(request)?.kind !== "latched",
            },
          ],
          { "retained pickup": rigid },
        ),
      );
      catchVeto = {
        remove() {
          const pose = present(
            nativeFrame().get(stencil),
            "missing retry donor",
          );
          const impulse = load(
            stencil,
            "N s",
            -5,
            0,
            present(pose.mass, "missing retry mass").centre,
          );
          take(
            w.edit((d) => {
              d.withdraw(veto);
              d.submit(loads, "Corrected start impulse", impulse, captureLoad);
            }),
          );
        },
      };
    }
    take(
      w.edit((d) => {
        if (costs.pickupImpulse) {
          const centre = present(
            f.get(stencil)?.mass,
            "missing corrected source mass",
          ).centre;
          d.submit(
            loads,
            "Corrected start impulse",
            load(stencil, "N s", costs.pickupImpulse, 0, centre),
            captureLoad,
          );
        }
        d.submit(receptions, "Pickup pass", request, captureReception);
      }),
    );
  }
  function missedStock() {
    const f = nativeFrame();
    if (
      f.canReceive(stencil) &&
      !f.connection(handoff) &&
      !f.connection(mounting)
    )
      take(
        w.edit((d) =>
          d.submit(
            receptions,
            "Collector receives missed stencil",
            collect,
            captureReception,
          ),
        ),
      );
  }
  function strikeCollectorMark() {
    const f = nativeFrame();
    if (f.reception(collect)?.kind !== "collected") return;
    const pose = present(f.get(collector), "missing collector");
    const markVelocity = bodyPointVelocity(pose, collectorMark);
    if (Math.abs(markVelocity.yPerSecond - pose.vy) < 0.01)
      throw Error("collection did not change the material lever");
    take(
      w.edit((d) =>
        d.submit(
          loads,
          "Strike the original collector mark",
          load(collector, "N s", 2, 0, collectorMark),
          captureLoad,
        ),
      ),
    );
  }
  function cutRemainingSheet() {
    take(
      w.edit((d) =>
        d.submit(
          loads,
          "Divide the spent sheet",
          separating(load(sheetId, "N", 0, 0, localAt(sheetId)), split),
          captureLoad,
        ),
      ),
    );
  }
  function awardGrains() {
    const f = nativeFrame();
    const donor = present(f.member(rightKey), "missing spent share");
    const allocated = take(
      offerStockToGrains(
        w,
        { accepted: f, id: donor, departure },
        { accepted: take(w.read(grains)), credit },
        { numbers: [101, 102], axis: [1, 0] },
        (d, offer) => {
          for (const side of [0, 1] as const)
            d.contribute(
              credit,
              {
                source:
                  side === 0 ? "Left luminous grain" : "Right luminous grain",
                decide: () => "once",
              },
              (value: StockBirth) => value,
              ["share"],
              { share: offer(side) },
              (share, interval) =>
                share?.interval === interval ? share : skipContribution,
              captureStockBirth,
            );
        },
      ),
    );
    take(
      w.edit((d) => {
        d.derive(
          whole(allocation, Object.is),
          (value: StockAllocation<symbol> | null) => value,
          ["measured stock"],
          { "measured stock": current(allocated.record, keep, Object.is) },
          (record) => record,
        );
      }),
    );
  }
  function brakeRigid() {
    const f = nativeFrame();
    take(
      w.edit((d) => {
        for (const { key } of roster) {
          const id = f.member(key);
          const pose = id && f.get(id);
          if (!pose?.mass) continue;
          const { mass, inertia, centre } = pose.mass;
          if (pose.vx || pose.vy)
            d.submit(
              loads,
              "Press brake",
              load(pose.id, "N s", -mass * pose.vx, -mass * pose.vy, centre),
              captureLoad,
            );
          if (pose.spin)
            for (const side of [-1, 1]) {
              const k = -side * inertia * pose.spin;
              d.submit(
                loads,
                "Brake moment",
                load(
                  pose.id,
                  "N s",
                  -Math.sin(pose.angle) * k,
                  Math.cos(pose.angle) * k,
                  localAt(pose.id, centre.x + side * 0.5, centre.y),
                ),
                captureLoad,
              );
            }
        }
      }),
    );
  }

  const at = (tick: number, perform: PressCue["perform"]): PressCue => ({
    when: () => tick,
    perform,
  });
  const cues: readonly PressCue[] = [
    at(1, pressTap),
    at(3, pressTap),
    ...(options.front === "edited"
      ? [
          at(4, (tick) => {
            take(
              w.set(front, raw.front.retime(frontTime(tick), q("mm/s", 50))),
            );
          }),
        ]
      : []),
    {
      when: () => {
        const due = raw.front.due(grid);
        return opening === undefined && due ? due.value - 1 : undefined;
      },
      perform: releaseSupport,
    },
    at(pickupTick, pickupPass),
    at(21, missedStock),
    at(22, strikeCollectorMark),
    at(23, cutRemainingSheet),
    at(24, awardGrains),
    {
      when: () => braking,
      perform() {
        braking = undefined;
        brakeRigid();
      },
    },
  ];
  function nextCue(after: number) {
    let next = Infinity;
    for (const { when } of cues) {
      const tick = when();
      if (tick !== undefined && tick > after) next = Math.min(next, tick);
    }
    return next;
  }
  function nextWake() {
    const at = w.time.tick.value;
    const next = Math.min(w.time.wake?.tick.value ?? Infinity, nextCue(at));
    if (!Number.isFinite(next)) return undefined;
    const when = tick(next);
    const delay = w.time.delayUntil(when);
    return delay ? { tick: when, delay } : undefined;
  }
  function pay(time: Elapsed, once = false): PressOperation {
    let available = time;
    do {
      const before = w.time.tick.value;
      const cue = nextCue(before);
      const distance = cue - before;
      const result = w.time.elapse(
        available,
        once ? 1 : Number.isFinite(distance) ? distance : undefined,
      );
      finishReading();
      for (const event of result.transfers)
        transfers.get(event.interval.end.value)?.sources.push(event.source);
      if (!result.accepted) {
        refusal = failure(result);
        return stopped(refusal);
      }
      if (w.time.tick.value === cue)
        for (const { when, perform } of cues) if (when() === cue) perform(cue);
      if (once) break;
      available = elapsed(0);
    } while (w.time.backlog);
    if (watch.failure || trace.failure)
      throw Error("accepted press observation failed");
    return yes;
  }

  return {
    read: () =>
      reading(w.time.tick.value, w.revision, w.time.backlog, nativeWork.steps),
    history: () => frames.slice(),
    receipts: () =>
      Array.from(transfers.values(), ({ sources, ...info }) => ({
        ...info,
        sources: sources.slice(),
      })),
    work: () => ({
      ...nativeWork,
      ...rowWork,
      sensorQueries,
      accountedKg:
        raw.allocation?.shares.reduce((sum, s) => sum + s.mass.value, 0) ?? 0,
    }),
    referenceScan() {
      let visited = 0;
      raw.population.visit(() => {
        visited++;
      });
      return visited;
    },
    takeWear: () =>
      unseenWear
        .read()
        .flatMap((event) =>
          event.kind === "occurrence" ? [event.payload] : [],
        ),
    elapse: (time) => (refusal ? stopped(refusal) : pay(time)),
    setRate(rate) {
      const result = w.time.setRate(rate);
      return result.accepted ? yes : stopped(failure(result));
    },
    retry() {
      if (!refusal || !catchVeto)
        return stopped("The press has no pending pickup repair.");
      catchVeto.remove();
      catchVeto = undefined;
      refusal = undefined;
      return pay(elapsed(0), true);
    },
    strike() {
      if (refusal || nextWake())
        return stopped("Let the press settle before striking.");
      const f = nativeFrame();
      const id = strikeId(f);
      const pose = present(f.get(id), "missing strike target");
      take(
        w.edit((d) =>
          d.submit(
            loads,
            "Strike the settled survivor",
            load(
              id,
              "N s",
              2,
              0,
              present(pose.mass, "missing strike mass").centre,
            ),
            captureLoad,
          ),
        ),
      );
      braking = w.time.tick.value + 6;
      return yes;
    },
    dispose() {
      if (!closed) {
        closed = true;
        watch.unsubscribe();
        trace.unsubscribe();
        unseenWear.unsubscribe();
        take(w.dispose());
      }
    },
    get rate() {
      return w.time.rate;
    },
    get wake() {
      return nextWake();
    },
  };
}
