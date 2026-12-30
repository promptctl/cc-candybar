import {
  accepted,
  captureLaunch,
  connectedRegions,
  createTimedWorld,
  current,
  measurements,
  overload,
  pointVelocity,
  sampleField,
  skipContribution,
  worldPoint,
  type Bonded,
  type Evolved,
  type Flight,
  type GrainAcceleration,
  type Launch,
} from "@promptctl/candymotion";
import {
  actuation,
  assembly,
  captureLoad,
  onCarrier,
  separating,
  type AssemblyFrame,
  type Pose,
} from "@promptctl/candymotion/rapier";
import {
  anchor,
  check,
  failure,
  identities,
  load,
  markMath,
  measuredFork,
  near,
  present,
  q,
  take,
  tick,
  worldPointAt,
} from "./measure.js";
import {
  captureGrainAcceleration,
  captureGrainImpulse,
  fan,
  fieldOf,
  fieldTarget,
  grain,
  inventory,
  lampAt,
  launch,
  populations,
  sameTarget,
  selectedAcceleration,
  selectPulse,
} from "./particles.js";
import { box, fixed, matter, type Rapier } from "./rigid-controls.js";
import { stockOf, type Variant } from "./stock.js";

export const stepMs = 10;
export const birthTick = 7;
export const sourceWithdrawalTick = 12;
export const exitTick = 160;
const plateKey = Symbol("carrier"),
  bracketKey = Symbol("bracket"),
  floorKey = Symbol("floor");
const rollerKey = Symbol("test roller"),
  pinKey = Symbol("plate bearing");

export function installPlate(rapier: Rapier, variant: Variant) {
  const { fork, counts } = measuredFork(rapier);
  const stock = stockOf(variant);
  const world = createTimedWorld(
    Symbol("plate study"),
    q("simulation ms", stepMs),
  );
  const [rigid, loads] = take(
    world.edit((d) =>
      assembly(d, fork, {
        gravity: { x: 0, y: -9.81 },
        solverIterations: 16,
        bodies: [
          {
            id: plateKey,
            x: 0,
            y: 2.8,
            shape: { kind: "plate", region: stock.source, metresPerUnit: 1 },
            motion: matter(stock.spec.density),
            friction: 0.8,
          },
          box(bracketKey, -1.55, 4.72, 0.16, 0.16, fixed),
          box(floorKey, 0, -0.28, 11, 0.28, fixed),
          box(rollerKey, 2.48, 2.42, 0.2, 0.2, matter(4, -10, 0), 0.08),
        ],
      }),
    ),
  );
  const read = () => take(world.read(rigid));
  const carrier = present(read().member(plateKey), "initial carrier");
  const bracket = present(read().member(bracketKey), "bracket");
  const floor = present(read().member(floorKey), "floor");
  const roller = present(read().member(rollerKey), "roller");
  const localHinge = stock.parentFrame.on(carrier, stock.hinge);
  take(
    world.set(rigid, {
      kind: "pin",
      key: pinKey,
      a: anchor(bracket, 0, -0.17),
      b: localHinge,
      contacts: false,
    }),
  );
  const pin = present(read().connection(pinKey), "plate pin");
  const split = onCarrier(carrier, stock.division);
  const leftKey = split.key(stock.left.id),
    rightKey = split.key(stock.right.id);
  take(
    world.set(rigid, {
      kind: "follow",
      id: pin.id,
      split,
      part: stock.left.id,
      at: stock.hinge,
    }),
  );
  const upperPull = actuation(
    load(carrier, "N", 12, 0, worldPointAt(1.62, 4.05)),
  );
  const lastForce = load(carrier, "N", 12, 0, worldPointAt(1.62, 1.5));
  const lastPull = separating(lastForce, split);
  const pose = (id: symbol) => present(read().get(id), "live rigid member");
  return {
    world,
    rigid,
    loads,
    counts,
    stock,
    read,
    pose,
    carrier,
    bracket,
    floor,
    roller,
    pin,
    split,
    leftKey,
    rightKey,
    upperPull,
    lastForce,
    lastPull,
  };
}

// Replay the final solve with the same carrier, pin, force and impact in a separate world.
// The public post-split reading represents the new members and the old solve's participation.
export function solvedCarrierControl(rapier: Rapier, variant: Variant) {
  const p = installPlate(rapier, variant);
  take(p.world.time.advance(1));
  take(
    p.world.edit((d) =>
      d.submit(p.loads, "upper bridge pull", p.upperPull, captureLoad),
    ),
  );
  take(p.world.time.advance(2));
  take(
    p.world.edit((d) => {
      d.submit(p.loads, "lower bridge pull", p.lastForce, captureLoad);
      d.submit(p.loads, "retry correction", correction(p), captureLoad);
    }),
  );
  const report = p.world.time.advance(1);
  take(report);
  const result = { pose: p.pose(p.carrier), contacts: p.read().contacts };
  take(p.world.dispose());
  return result;
}

function correction(plate: ReturnType<typeof installPlate>) {
  const { x, y } = plate.pose(plate.carrier);
  return load(plate.carrier, "N s", 0.5, 0, worldPointAt(x, y));
}

interface Share {
  readonly kg: number;
  readonly inertia: number;
}
type SplitDecision = "upper" | "lower" | undefined;

export function createStudy(
  rapier: Rapier,
  variant: Variant,
  acceptImmediately = false,
) {
  const p = installPlate(rapier, variant);
  const {
    world,
    stock,
    carrier,
    rigid,
    loads,
    read,
    leftKey,
    rightKey,
    pin,
    upperPull,
    lastPull,
  } = p;
  const life = identities();
  life.name(rigid, "rigid reading");
  life.name(loads, "rigid integration");
  life.name(carrier, "marked carrier");
  life.name(p.bracket, "bracket");
  life.name(p.floor, "floor");
  life.name(p.roller, "test roller");
  life.name(pin.id, "plate bearing");
  life.name(stock.upper.id, "bridge upper");
  life.name(stock.lower.id, "bridge lower");
  life.name(stock.left.id, "hinge stock");
  life.name(stock.right.id, "marked stock");

  const dustRows = populations(variant);
  const [a, aLaunch, aAccel, aPair, b, bLaunch, bAccel, bPair] = take(
    world.edit((d) => dustRows.install(d)),
  );
  life.name(a, "dust reading");
  life.name(b, "peer reading");
  life.name(aLaunch, "dust launch inlet");
  life.name(bLaunch, "peer launch inlet");
  life.name(aAccel, "dust acceleration inlet");
  life.name(bAccel, "peer acceleration inlet");
  life.name(aPair, "dust impulse endpoint");
  life.name(bPair, "peer impulse endpoint");
  const owners = take(world.inspect()).work;
  life.name(
    present(
      owners.find((w) => w.outputs.some((o) => o.target === a)),
      "dust receiver",
    ).owner,
    "dust integration",
  );
  life.name(
    present(
      owners.find((w) => w.outputs.some((o) => o.target === b)),
      "peer receiver",
    ).owner,
    "peer integration",
  );

  take(
    world.set(a, {
      kind: "emit",
      grains: [launch(0, 0, 5.5), launch(8, -2, 7, 1.5)],
    }),
  );
  take(
    world.set(b, {
      kind: "emit",
      grains: [launch(0, 0.5, 5.5), launch(1, 9, 7), launch(2, 5, 8, 0.16)],
    }),
  );
  const stockAccount = take(
    world.install(
      {
        id: Symbol("plate inventory"),
        initial: {
          kg: stock.parentMass.mass,
          inertia: stock.parentMass.inertia,
        },
      },
      Object.freeze,
    ),
  );
  life.name(stockAccount, "carrier material account");
  const bonds = take(
    world.install(
      { id: Symbol("bridge graph"), initial: stock.links },
      (b: Bonded) => b,
    ),
  );
  const allow = take(
    world.install({
      id: Symbol("split reader ready"),
      initial: acceptImmediately,
    }),
  );
  const opens = measurements(
    (value: {
      failed: NonNullable<ReturnType<typeof overload>>;
      groups: number;
    }) => value,
  );
  const upperActuator = Symbol("upper jack"),
    lowerActuator = Symbol("lower jack");
  const proposals: {
    tick: number;
    attemptedAdvance: number;
    left: Pose;
    right: Pose;
    pinRemapped: boolean;
    oldParticipated: boolean;
  }[] = [];
  const bridgeInputs = {
    solved: current(rigid, (f) => f, Object.is),
    bonds: accepted(bonds, (b) => b, Object.is),
  };
  type BridgeInputs = readonly [AssemblyFrame, Bonded];
  type Roles = readonly ["solved", "bonds"];
  const [bridgeJournal] = take(
    world.edit(
      (d) =>
        [
          d.transform<
            number,
            BridgeInputs,
            SplitDecision,
            Roles,
            typeof bridgeInputs,
            undefined,
            string
          >(
            {
              initial: 0,
              evolve(
                prior,
                [solved, graph],
                interval,
              ): Evolved<number, SplitDecision, string> {
                const upper = prior === 0 && solved.applied(upperPull);
                const lower = prior === 1 && solved.applied(lastPull);
                if (!upper && !lower)
                  return { next: prior, output: undefined, needs: [] };
                const bond = upper ? stock.upper : stock.lower;
                const pull = upper ? upperPull : lastPull;
                const failed = present(
                  overload(
                    {
                      connection: bond.id,
                      axis: { frame: "world", x: 1, y: 0 },
                    },
                    {
                      actuator: upper ? upperActuator : lowerActuator,
                      force: pull.force,
                    },
                    interval,
                    (q) => q.value > 10,
                  ),
                  "strict overload",
                );
                const groups = connectedRegions(graph.without(bond.id)).length;
                check(
                  groups === (upper ? 1 : 2),
                  "bridge graph matches solved topology",
                );
                if (lower) {
                  const left = present(
                    solved.get(
                      present(solved.member(leftKey), "proposed hinge piece"),
                    ),
                    "proposed hinge pose",
                  );
                  const right = present(
                    solved.get(
                      present(solved.member(rightKey), "proposed marked piece"),
                    ),
                    "proposed marked pose",
                  );
                  const proposedPin = present(
                    solved.connection(pinKey),
                    "proposed pin remap",
                  );
                  const pinRemapped =
                    proposedPin.id === pin.id &&
                    proposedPin.b.frame.local === left.id;
                  const oldParticipated = solved.participated(carrier);
                  check(
                    !solved.canReceive(carrier) &&
                      oldParticipated &&
                      !solved.participated(left.id) &&
                      !solved.participated(right.id) &&
                      pinRemapped,
                    "solve roster and final roster must differ",
                  );
                  // A probe of proposals is intentionally outside the accepted trace.
                  proposals.push({
                    tick: interval.end.value,
                    attemptedAdvance: p.counts.advances,
                    left,
                    right,
                    pinRemapped,
                    oldParticipated,
                  });
                }
                return {
                  next: prior + 1,
                  output: upper ? "upper" : "lower",
                  needs: [],
                  occurrences: [
                    opens.at(
                      interval.step,
                      upper ? "upper bridge failed" : "lower bridge failed",
                      { failed, groups },
                    ),
                  ],
                };
              },
            },
            ["solved", "bonds"],
            bridgeInputs,
            (solved, graph) => [solved, graph],
            (decision, d) => {
              if (!decision) return undefined;
              if (decision === "upper")
                return d.set(bonds, stock.links.without(stock.upper.id));
              const next = stock.links.without(stock.upper.id, stock.lower.id);
              d.set(bonds, next);
              d.split(
                stockAccount,
                "plate stock distribution",
                [stock.left.id, stock.right.id],
                (id): Share => {
                  const m =
                    id === stock.left.id ? stock.leftMass : stock.rightMass;
                  return { kg: m.mass, inertia: m.inertia };
                },
                (shares) =>
                  [...shares.values()].reduce(
                    (sum, share) => sum + share.kg,
                    0,
                  ) === stock.parentMass.mass,
                (share: Share) => Object.freeze(share),
              );
              return undefined;
            },
          ),
        ] as const,
    ),
  );
  life.name(bridgeJournal, "bridge failure journal");

  // [LAW:one-way-deps] The required reader can refuse the proposed pose; it cannot publish rigid state.
  const readerApproval = accepted(allow);
  const [approvalReader] = take(
    world.edit(
      (d) =>
        [
          d.transform<
            boolean,
            readonly [AssemblyFrame, boolean],
            undefined,
            readonly ["solved", "allow"],
            {
              solved: typeof bridgeInputs.solved;
              allow: typeof readerApproval;
            },
            undefined
          >(
            {
              initial: false,
              evolve(seen, [solved, allowed]) {
                if (!seen && solved.applied(lastPull)) {
                  check(
                    solved.member(leftKey) !== undefined &&
                      solved.member(rightKey) !== undefined,
                    "downstream gate only runs after actual successors exist",
                  );
                  if (!allowed)
                    throw new Error(
                      "successor reader has not accepted the material destination",
                    );
                  return { next: true, output: undefined, needs: [] };
                }
                return { next: seen, output: undefined, needs: [] };
              },
            },
            ["solved", "allow"],
            { solved: bridgeInputs.solved, allow: readerApproval },
            (solved, allowed) => [solved, allowed],
            () => undefined,
          ),
        ] as const,
    ),
  );
  life.name(approvalReader, "required successor reader");

  const reader = take(world.subscribe(bridgeJournal));
  const contactReader = take(world.subscribe(loads));
  const clockArm = take(
    world.install({ id: Symbol("scheduled lower pull"), initial: false }),
  );
  const birthArm = take(
    world.install({ id: Symbol("birth supply armed"), initial: false }),
  );
  const fanSelection = take(
    world.install({ id: Symbol("acceleration sources"), initial: 2 }),
  );
  const exitArm = take(
    world.install({ id: Symbol("dust collection"), initial: false }),
  );
  const mark = (frame: AssemblyFrame) => {
    const child = frame.member(rightKey);
    const marked = present(frame.get(child ?? carrier), "marked material pose");
    const offset = (
      child === undefined ? stock.parentFrame : stock.rightFrame
    ).on(marked.id, stock.ink);
    return {
      pose: marked,
      offset,
      position: worldPoint(marked, offset),
      velocity: pointVelocity(marked, offset),
    };
  };
  const [
    emitter,
    birthAlarm,
    lowerAlarm,
    removeNegative,
    exitAlarm,
    lowerSupply,
  ] = take(
    world.edit(
      (d) =>
        [
          d.contribute(
            aLaunch,
            {
              source: "off-centre mark · external grain supply",
              decide: () => "once",
            },
            (value: Launch) => value,
            ["enabled", "carrier"],
            {
              enabled: accepted(birthArm),
              carrier: current(rigid, mark, (a, b) => a.pose === b.pose),
            },
            (enabled, marked) =>
              enabled
                ? launch(
                    9,
                    marked.position.x,
                    marked.position.y,
                    marked.velocity.xPerSecond + 1,
                    marked.velocity.yPerSecond,
                  )
                : skipContribution,
            captureLaunch,
          ),
          d.at(tick(birthTick - 1), "arm grain supply", birthArm, () => true),
          d.at(
            tick(3),
            "submit lower pull at the accepted prefix",
            clockArm,
            () => true,
          ),
          d.at(
            tick(sourceWithdrawalTick),
            "withdraw negative acceleration",
            fanSelection,
            () => 1,
          ),
          d.at(
            tick(exitTick - 1),
            "open collection trays",
            exitArm,
            () => true,
          ),
          d.contribute(
            loads,
            { source: "lower bridge pull", decide: () => "once" },
            (amount: typeof lastPull) => amount,
            ["armed"],
            { armed: accepted(clockArm) },
            (armed) => (armed ? lastPull : skipContribution),
            captureLoad,
          ),
        ] as const,
    ),
  );
  life.name(emitter, "mark emitter");
  life.name(birthAlarm, "birth clock deadline");
  life.name(lowerAlarm, "lower pull clock deadline");
  life.name(removeNegative, "source withdrawal deadline");
  life.name(exitAlarm, "exit clock deadline");
  life.name(lowerSupply, "lower jack supply");
  take(
    world.edit(
      (d) =>
        [
          d.queueRelease(
            tick(birthTick),
            "withdraw external grain supply",
            emitter,
          ),
        ] as const,
    ),
  );

  type Scope<F> = F extends Flight<infer P> ? P : never;
  const fieldHandlers = take(
    world.edit((d) => {
      const source = accepted(fanSelection);
      return [
        ...[0, 8, 9].map((number) =>
          d.contribute(
            aAccel,
            { source: "selected dust acceleration", decide: () => "repeat" },
            (amount: GrainAcceleration<Scope<DustFrame>>) => amount,
            ["target", "source"],
            {
              target: accepted(
                a,
                fieldTarget<Scope<DustFrame>>(number),
                sameTarget,
              ),
              source,
            },
            (target, state, interval) =>
              selectedAcceleration(target, variant, state, interval),
            captureGrainAcceleration,
          ),
        ),
        ...[0, 1, 2].map((number) =>
          d.contribute(
            bAccel,
            { source: "selected peer acceleration", decide: () => "repeat" },
            (amount: GrainAcceleration<Scope<PeerFrame>>) => amount,
            ["target", "source"],
            {
              target: accepted(
                b,
                fieldTarget<Scope<PeerFrame>>(number),
                sameTarget,
              ),
              source,
            },
            (target, state, interval) =>
              selectedAcceleration(target, variant, state, interval),
            captureGrainAcceleration,
          ),
        ),
      ];
    }),
  );
  fieldHandlers.forEach((ref, i) =>
    life.name(ref, i < 3 ? "dust field selector" : "peer field selector"),
  );

  function sendPair() {
    const pairAllowed = take(
      world.install({
        id: Symbol("pair reader accepts both drifts"),
        initial: acceptImmediately,
      }),
    );
    const proposals: { dustX: number; peerX: number }[] = [];
    const [pulse] = take(
      world.edit((d) => {
        const pulse = d.transferEach(
          { from: bPair, to: aPair },
          { source: "cross-population pulse", decide: () => "once" },
          (x: ReturnType<typeof selectPulse>) => x,
          ["dust", "peer"],
          {
            dust: accepted(a, (f) => f, Object.is),
            peer: accepted(b, (f) => f, Object.is),
          },
          (dust, peer) => selectPulse(dust, peer),
          captureGrainImpulse,
        );
        const inputs = {
          dust: current(a, (f) => f, Object.is),
          peer: current(b, (f) => f, Object.is),
          allowed: accepted(pairAllowed),
        };
        const checkPair = d.transform<
          number,
          readonly [DustFrame, PeerFrame, boolean],
          undefined,
          readonly ["dust", "peer", "allowed"],
          typeof inputs,
          undefined
        >(
          {
            initial: 0,
            evolve(prior, [dust, peer, allowed]) {
              proposals.push({
                dustX: present(grain(dust, 0), "dust proposal").at.x,
                peerX: present(grain(peer, 0), "peer proposal").at.x,
              });
              if (!allowed)
                throw new Error("pair reader refused both proposed drifts");
              return { next: prior + 1, output: undefined, needs: [] };
            },
          },
          ["dust", "peer", "allowed"],
          inputs,
          (dust, peer, allowed) => [dust, peer, allowed],
          () => undefined,
        );
        const end = tick(world.time.tick.value + 1);
        d.queueRelease(end, "one shot ends at pulse interval", pulse);
        d.queueRelease(end, "pair reader completed", checkPair);
        return [pulse] as const;
      }),
    );
    life.name(pulse, "pair selector");
    return { proposals, repair: () => take(world.set(pairAllowed, true)) };
  }

  type DustFrame = ReturnType<typeof readingA>;
  type PeerFrame = ReturnType<typeof readingB>;
  const readingA = () => take(world.read(a));
  const readingB = () => take(world.read(b));
  type Exit =
    | readonly [ReturnType<typeof inventory>, ReturnType<typeof inventory>]
    | undefined;
  const exitInputs = {
    dust: current(a, (f) => f, Object.is),
    peer: current(b, (f) => f, Object.is),
    open: accepted(exitArm),
  };
  const [collector] = take(
    world.edit(
      (d) =>
        [
          d.transform<
            boolean,
            readonly [DustFrame, PeerFrame, boolean],
            Exit,
            readonly ["dust", "peer", "open"],
            typeof exitInputs,
            undefined,
            string
          >(
            {
              initial: false,
              evolve(done, [dust, peer, open]) {
                if (done || !open)
                  return { next: done, output: undefined, needs: [] };
                return {
                  next: true,
                  output: [inventory(dust, 1), inventory(peer, 2)],
                  needs: [],
                  occurrences: ["collection trays received grains"],
                };
              },
            },
            ["dust", "peer", "open"],
            exitInputs,
            (dust, peer, open) => [dust, peer, open],
            (collected, d, self) => {
              if (collected) {
                d.exit(a, "dust to collection tray", collected[0], (x) => x);
                d.exit(b, "peer to collection tray", collected[1], (x) => x);
                for (const ref of [
                  ...fieldHandlers,
                  a,
                  aLaunch,
                  b,
                  bLaunch,
                  self,
                ])
                  d.withdraw(ref);
              }
              return undefined;
            },
            (decision) => decision,
          ),
        ] as const,
    ),
  );
  life.name(collector, "tray collection");

  const nameGrains = (
    af: Pick<Flight, "member"> | undefined,
    bf: Pick<Flight, "member"> | undefined,
  ) => {
    for (const [frame, roles] of [
      [
        af,
        [
          [0, "dust pair"],
          [8, "dust transit"],
          [9, "marked grain"],
        ],
      ],
      [
        bf,
        [
          [0, "peer pair"],
          [1, "peer cycling grain"],
          [2, "peer survivor"],
        ],
      ],
    ] as const) {
      for (const [number, role] of roles) {
        const id = frame?.member(number);
        if (id) life.name(id, role);
      }
    }
  };

  function snapshot() {
    const reading = world.read(rigid);
    const frame = take(reading);
    const left = frame.member(leftKey),
      right = frame.member(rightKey);
    if (left) life.name(left, "hinge piece");
    if (right) life.name(right, "marked piece");
    const aRead = world.read(a),
      bRead = world.read(b);
    const af = aRead.accepted ? aRead.result : undefined,
      bf = bRead.accepted ? bRead.result : undefined;
    nameGrains(af, bf);
    const marked = mark(frame);
    const sourcePose = left
      ? present(frame.get(left), "mount pose")
      : marked.pose;
    const lamp = lampAt(sourcePose, [0.05, 1.35]);
    const probe = worldPointAt(
      lamp.source.at.x + lamp.source.forward[0],
      lamp.source.at.y + lamp.source.forward[1],
    );
    const state = take(world.read(fanSelection));
    return {
      tick: reading.tick.value,
      revision: reading.revision,
      carrier: frame.get(carrier),
      left: left ? frame.get(left) : undefined,
      right: right ? frame.get(right) : undefined,
      bracket: frame.get(p.bracket),
      floor: frame.get(p.floor),
      roller: frame.get(p.roller),
      pin: frame.connection(pinKey),
      mark: marked.position,
      markVelocity: marked.velocity,
      lamp: { ...lamp.source, intensity: lamp.read(probe, reading.tick) },
      bonds: take(world.read(bonds)).bonds.map((b) => b.id),
      contacts: frame.contacts,
      selection: {
        state,
        sample: sampleField(
          fieldOf(variant, state),
          worldPointAt(0.3, 5.5),
          reading.tick,
        ),
      },
      dust: af ? inventory(af, 1) : undefined,
      peer: bf ? inventory(bf, 2) : undefined,
      native: { ...p.counts },
    };
  }
  nameGrains(take(world.read(a)), take(world.read(b)));

  function recycleRow() {
    const prior = take(world.read(b));
    const removed = present(prior.member(1), "cycling peer");
    const survivor = present(prior.member(2), "peer kept through compaction");
    if (variant === "offset") {
      const dustBefore = take(world.read(a));
      const oldTransit = present(
        grain(dustBefore, 8),
        "dust transit about to be recycled",
      );
      take(world.set(a, { kind: "retire", id: oldTransit.id }));
      take(
        world.set(a, {
          kind: "emit",
          grains: [
            launch(
              8,
              oldTransit.at.x,
              oldTransit.at.y,
              oldTransit.velocity.xPerSecond,
              oldTransit.velocity.yPerSecond,
            ),
          ],
        }),
      );
      const next = take(world.read(a));
      nameGrains(next, undefined);
      check(
        next.member(8) !== oldTransit.id &&
          next.member(9) === dustBefore.member(9),
        "dust compaction changed the launch lifetime",
      );
    }
    take(world.set(b, { kind: "retire", id: removed }));
    take(world.set(b, { kind: "emit", grains: [launch(1, 9, 7, -0.1)] }));
    const next = take(world.read(b));
    const replacement = present(next.member(1), "replacement peer");
    nameGrains(undefined, next);
    check(
      replacement !== removed &&
        next.member(2) === survivor &&
        next.get(removed) === undefined,
      "compaction/reuse changed lifetime",
    );
    const stale = failure(world.set(b, { kind: "retire", id: removed }));
    return {
      removed,
      replacement,
      survivor,
      stale,
      prior: prior.get(survivor),
      current: next.get(survivor),
    };
  }

  function checkBirth() {
    const frame = read(),
      m = mark(frame);
    const entry = present(grain(take(world.read(a)), 9), "clock-born grain");
    const expected = markMath(m.pose, m.offset.x, m.offset.y);
    near(entry.at.x, expected.x, 1e-10, "clock birth x");
    near(entry.at.y, expected.y, 1e-10, "clock birth y");
    near(entry.velocity.xPerSecond, expected.vx + 1, 1e-10, "clock birth vx");
    near(entry.velocity.yPerSecond, expected.vy, 1e-10, "clock birth vy");
    check(
      Math.hypot(expected.vx - m.pose.vx, expected.vy - m.pose.vy) > 0.01,
      "off-centre launch control has no rotation",
    );
    return {
      entry,
      expected,
      centre: m.pose,
      offset: m.offset,
      transit: grain(take(world.read(a)), 8),
    };
  }

  return {
    ...p,
    life,
    a,
    b,
    aPair,
    bPair,
    dustRows,
    fieldHandlers,
    bonds,
    stockAccount,
    reader,
    opens,
    proposals,
    allow,
    contactReader,
    birthAlarm,
    mark,
    snapshot,
    sendPair,
    recycleRow,
    checkBirth,
    commandUpper: () =>
      take(
        world.edit((d) =>
          d.submit(loads, "upper bridge pull", upperPull, captureLoad),
        ),
      ),
    legalRetry: () =>
      take(
        world.edit((d) => {
          d.submit(loads, "retry correction", correction(p), captureLoad);
          d.set(allow, true);
        }),
      ),
    release: () => take(world.set(rigid, { kind: "release", id: pin.id })),
    strike() {
      const id = present(read().member(rightKey), "free marked piece");
      const { x, y } = p.pose(id);
      return take(
        world.edit((d) =>
          d.submit(
            loads,
            "wake marked piece",
            load(id, "N s", 0, stock.rightMass.mass * 1.2, worldPointAt(x, y)),
            captureLoad,
          ),
        ),
      );
    },
    fanAt: (x: number, y: number) =>
      sampleField(fan, worldPointAt(x, y), world.time.tick),
  };
}

export type Study = ReturnType<typeof createStudy>;
export type StudyReading = ReturnType<Study["snapshot"]>;
