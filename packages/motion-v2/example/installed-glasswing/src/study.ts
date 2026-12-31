import {
  accepted,
  claim,
  createTimedWorld,
  current,
  fixedMoment,
  inducedMoment,
  placedVectorField,
  sampleField,
  skipContribution,
  type Advance,
  type Lifetime,
  type Quantity,
  type Tick,
  type TimedEdit,
} from "@promptctl/candymotion";
import {
  assembly,
  captureLoad,
  contactOf,
  type AssemblyFrame,
  type Body,
  type BodyId,
  type loadRapier,
} from "@promptctl/candymotion/rapier";
import { ms, step } from "../../drive.js";
import { centreLoad } from "../../rapier-magnetic-materials.js";
import { counted, nativeCost } from "../../rapier-counters.js";
import { result } from "../../result.js";
import { signParts, type Glazing } from "./parts.js";

const scope = Symbol("Glasswing");
const materialAxes = Symbol("Coil axes");
const mass = 2;
const second = step.value / 1000;
const wingWidth = 2.95;
const wingHeight = 0.5;
const cutover = -0.135;
const maximumSteering = 4;
const openingSource = "Clearance drive";
const fixedSource = "Fixed coil";
const softSource = "Induced coil";
const strikeSource = "Free wing strike";

export const wingBumper = Object.freeze({
  x: 3.02,
  y: 0.5,
  halfWidth: 0.05,
  halfHeight: 0.55,
});

export type Layout = "record" | "packed";
export type Piece = "fixed" | "soft" | "brass" | "wing";
type Magnet = "fixed" | "soft";
type Fork = Awaited<ReturnType<typeof loadRapier>>;
type Edit = TimedEdit<typeof scope>;
type Aperture = ReturnType<ReturnType<typeof signParts>["aperture"]>;
interface Shutters {
  readonly left: boolean;
  readonly right: boolean;
  readonly reading: Aperture;
}
type Goals = Readonly<Record<Magnet, number>>;
interface DeliverySample {
  readonly receipts: Advance["transfers"];
  readonly occurrences: Advance["occurrences"];
}
const noDeliveries: DeliverySample = Object.freeze({
  receipts: Object.freeze([]),
  occurrences: Object.freeze([]),
});
type Placement = Pick<
  NonNullable<ReturnType<AssemblyFrame["get"]>>,
  "id" | "x" | "y" | "angle"
>;
const pieces = ["fixed", "soft", "brass", "wing"] as const;
const claimRoles = [claim("piece"), claim("seat")] as const;
function tickAt(value: number): Tick {
  return { unit: "simulation tick", value };
}
function gradient(value: number): Quantity<"T/m"> {
  return { unit: "T/m", value };
}
function flux(value: number): Quantity<"T"> {
  return { unit: "T", value };
}
const magnet = fixedMoment({ unit: "A·m²", value: 5 });
const induced = inducedMoment({ unit: "A·m²/T", value: 12.5 });

function sampleFlux(layout: Layout, current: number, x: number, when: Tick) {
  const at = { frame: "world" as const, x, y: 0 };
  const scale = current / 2;
  const provider =
    layout === "record"
      ? placedVectorField(
          {
            frame: materialAxes,
            origin: { frame: "world", x: 0, y: 0 },
            angle: 0,
          },
          "T",
          ({ frame, x, y }) => ({
            frame,
            x: flux(scale * (0.2 + 0.4 * x)),
            y: flux(-scale * 0.4 * y),
          }),
        )
      : {
          sample: (point: typeof at) => ({
            frame: "world" as const,
            x: flux(scale * (0.2 + 0.4 * point.x)),
            y: flux(-scale * 0.4 * point.y),
          }),
          get gradient(): never {
            throw Error(
              "the flux meter selected a gradient from the vector provider",
            );
          },
        };
  const measured = sampleField(provider, at, when);
  if (!measured) throw Error("expected a prescribed field at the material");
  return measured.x;
}

function tile(
  name: string,
  x: number,
  y: number,
  halfWidth: number,
  halfHeight: number,
  vx = 0,
  angle = 0,
): Body {
  return {
    id: Symbol(name),
    x,
    y,
    angle,
    shape: { kind: "box", halfWidth, halfHeight },
    motion: {
      kind: "dynamic",
      density: mass / (4 * halfWidth * halfHeight),
      vx,
    },
  };
}

function samePlacement(a: Placement, b: Placement) {
  return a.id === b.id && a.x === b.x && a.y === b.y && a.angle === b.angle;
}

function owned<P extends object>(value: P) {
  return Object.freeze(value);
}

export function glasswing(
  fork: Fork,
  layout: Layout = "record",
  unrelated = 0,
) {
  const world = createTimedWorld(scope, step);
  const { time } = world;
  const glass = signParts(layout);
  const native = nativeCost();
  const stock = {
    fixed: tile("Varnished magnet", 0, 2.9, 1, 0.5, 0.5, Math.PI / 3),
    soft: tile("Soft magnetic tile", 0.5, 5.2, 1, 0.5, -0.15),
    brass: tile("Brass tile", -0.7, 7.1, 0.45, 0.4, 0.6),
    wing: tile("Waiting wing", -0.225, 0.5, wingWidth, wingHeight),
  } as const;
  const stop: Body = {
    id: Symbol("Brass stop"),
    x: 0,
    y: 7.1,
    shape: { kind: "box", halfWidth: 0.05, halfHeight: 0.55 },
    motion: { kind: "fixed" },
  };
  const bumper: Body = {
    id: Symbol("Free wing bumper"),
    x: wingBumper.x,
    y: wingBumper.y,
    shape: {
      kind: "box",
      halfWidth: wingBumper.halfWidth,
      halfHeight: wingBumper.halfHeight,
    },
    motion: { kind: "fixed" },
  };
  const sleepers = Array.from({ length: unrelated }, (_, i) =>
    tile("Unrelated sleeper", 100 + 4 * i, 30, 1, 0.5),
  );
  const descriptions = [
    ...pieces.map((piece) => stock[piece]),
    stop,
    bumper,
    ...sleepers,
  ];
  const [
    state,
    port,
    amperes,
    glazing,
    opening,
    arrival,
    leftSeat,
    rightSeat,
    wingSeat,
  ] = result(
    world.edit(
      (draft) =>
        [
          ...assembly(
            draft,
            { ...fork, ...counted(fork, () => native) },
            {
              gravity: { x: 0, y: 0 },
              bodies: descriptions,
            },
          ),
          draft.install({ id: Symbol("Held current"), initial: 0 }),
          draft.install<Glazing>({ id: Symbol("Glazing"), initial: "iris" }),
          draft.install(
            {
              id: Symbol("Shutters"),
              initial: owned({
                left: false,
                right: false,
                reading: glass.aperture(false, false),
              }),
            },
            (value) => value,
          ),
          draft.install({ id: Symbol("Placed wing"), initial: false }),
          draft.slot({ id: Symbol("Left destination"), initial: -2 }),
          draft.slot({ id: Symbol("Right destination"), initial: 2 }),
          draft.slot({ id: Symbol("Wing destination"), initial: 0 }),
        ] as const,
    ),
  );
  const frame = () => result(world.read(state));
  function member(piece: Piece): BodyId {
    const id = frame().member(stock[piece].id);
    if (id === undefined) throw Error("the selected member is no longer live");
    return id;
  }
  const bodies = {
    fixed: member("fixed"),
    soft: member("soft"),
    brass: member("brass"),
    wing: member("wing"),
  };
  let poseReads = 0;
  function readPose(source: AssemblyFrame, id: BodyId) {
    poseReads++;
    const reading = source.get(id);
    if (!reading) throw Error("missing accepted tile");
    return reading;
  }
  function pose(piece: Piece, source: AssemblyFrame = frame()) {
    return readPose(source, bodies[piece]);
  }
  function referenceScan() {
    const source = frame();
    return descriptions.map(({ id }) => {
      const member = source.member(id);
      if (!member) throw Error("missing member in the full scan control");
      return readPose(source, member);
    });
  }

  const [fixedSlot, softSlot, wingSlot] = result(
    world.edit(
      (draft) =>
        [
          draft.slot({ id: Symbol("Fixed tile selection"), initial: 0 }),
          draft.slot({ id: Symbol("Soft tile selection"), initial: 1 }),
          draft.slot({ id: Symbol("Wing selection"), initial: 2 }),
        ] as const,
    ),
  );
  const slot = { fixed: fixedSlot, soft: softSlot };
  function seatFor(piece: Magnet, exchanged: boolean) {
    return (piece === "fixed") !== exchanged ? leftSeat : rightSeat;
  }
  function reserve(draft: Edit, exchanged: boolean) {
    return [
      draft.connect(claimRoles, {
        piece: fixedSlot,
        seat: seatFor("fixed", exchanged),
      }),
      draft.connect(claimRoles, {
        piece: softSlot,
        seat: seatFor("soft", exchanged),
      }),
    ] as const;
  }
  let wingEvaluations = 0;
  let fixedEvaluations = 0;
  let softEvaluations = 0;
  let steeringEvaluations = 0;
  const ready = accepted(opening, ({ reading }) => reading.clear);
  const wingPose = (source: AssemblyFrame) => pose("wing", source);
  const wingX = accepted(state, (reading) => wingPose(reading).x);
  const wingV = accepted(state, (reading) => wingPose(reading).vx);
  const [leftClaim, rightClaim, wingClaim] = result(
    world.edit((draft) => {
      const claims = reserve(draft, false);
      draft.derive(
        arrival,
        (done: boolean) => done,
        [0, 1, 2],
        [
          accepted(arrival),
          ready,
          current(
            state,
            wingPose,
            (a, b) => samePlacement(a, b) && a.sleeping === b.sleeping,
          ),
        ],
        (placed, clear, wing) =>
          placed ||
          (clear &&
            wing.sleeping &&
            glass.contains(wing, wingWidth, wingHeight)),
      );
      draft.contribute(
        port,
        { source: openingSource, decide: () => "repeat" },
        (value: number) => centreLoad(bodies.wing, "N", value),
        [0, 1, 2, 3],
        [ready, wingX, wingV, accepted(arrival)],
        (clear, x, vx, placed) => {
          wingEvaluations++;
          if (!clear || placed) return skipContribution;
          if (x < cutover) return 4;
          return vx > 0.009 ? -4 : skipContribution;
        },
        captureLoad,
      );
      return [
        ...claims,
        draft.connect(claimRoles, { piece: wingSlot, seat: wingSeat }),
      ] as const;
    }),
  );
  let reservations: readonly Lifetime<typeof scope>[] = [leftClaim, rightClaim];
  let drivers: readonly Lifetime<typeof scope>[] = [];

  const drive = accepted(amperes);
  const softX = accepted(state, (reading) => pose("soft", reading).x);
  const onReturn = accepted(
    state,
    (reading) => pose("wing", reading).x >= cutover,
  );
  result(
    world.edit((draft) => {
      draft.queue(tickAt(1), "Energize coil", amperes, () => 1);
      draft.queue(tickAt(2), "Full current", amperes, () => 2);
      draft.contribute(
        port,
        { source: fixedSource, decide: () => "repeat" },
        (newtons: number) => centreLoad(bodies.fixed, "N", newtons),
        [0],
        [drive],
        (amps) => {
          fixedEvaluations++;
          const response = magnet(gradient(0.2 * amps)).value;
          return response ? response : skipContribution;
        },
        captureLoad,
      );
      draft.contribute(
        port,
        { source: softSource, decide: () => "repeat" },
        (newtons: number) => centreLoad(bodies.soft, "N", newtons),
        [0, 1],
        [drive, softX],
        (amps, x, interval) => {
          softEvaluations++;
          if (!amps) return skipContribution;
          const response = induced(
            sampleFlux(layout, amps, x, interval.start),
            gradient(0.2 * amps),
          ).value;
          return response ? response : skipContribution;
        },
        captureLoad,
      );
    }),
  );

  function steer(draft: Edit, piece: Magnet, exchanged: boolean) {
    const goal = seatFor(piece, exchanged);
    return draft.contribute(
      port,
      { source: `Steer ${piece}`, decide: () => "repeat" },
      (amount: number) => centreLoad(bodies[piece], "N", amount),
      [0, 1, 2, 3, 4],
      [
        accepted(goal),
        accepted(state, (reading) => pose(piece, reading).x),
        accepted(state, (reading) => pose(piece, reading).vx),
        ready,
        onReturn,
      ],
      (destination, x, vx, clear, arriving) => {
        steeringEvaluations++;
        const braking = Math.max(
          -maximumSteering,
          Math.min(maximumSteering, (-mass * vx) / second),
        );
        const response =
          clear && arriving
            ? braking
            : maximumSteering * Math.sign(destination - x);
        return Math.abs(response) > 1e-5 ? response : skipContribution;
      },
      captureLoad,
    );
  }
  function goals(draft: Edit, exchanged: boolean) {
    for (const owner of [...reservations, ...drivers]) draft.withdraw(owner);
    return [
      ...reserve(draft, exchanged),
      steer(draft, "fixed", exchanged),
      steer(draft, "soft", exchanged),
    ] as const;
  }
  function acceptGoals(owners: readonly Lifetime<typeof scope>[]) {
    reservations = owners.slice(0, 2);
    drivers = owners.slice(2, 4);
  }
  function motion(source: AssemblyFrame) {
    return owned({
      tiles: owned({
        fixed: pose("fixed", source),
        soft: pose("soft", source),
        brass: pose("brass", source),
        wing: pose("wing", source),
      }),
      contacts: source.contacts,
    });
  }
  function mark(
    source: AssemblyFrame,
    kind: Glazing,
    placed: boolean,
    amps: number,
    shutters: Shutters,
  ) {
    const sample = motion(source);
    return owned({
      ...sample,
      print: glass.print(sample.tiles.fixed, kind),
      glass: glass.glass(kind),
      placed,
      amps,
      shutters,
    });
  }
  const history: Array<
    ReturnType<typeof mark> & { tick: number; revision: number }
  > = [];
  let arrivalTick: number | undefined;
  result(
    world.watch(
      [
        accepted(state, (value) => value, Object.is),
        accepted(glazing),
        accepted(arrival),
        accepted(amperes),
        accepted(opening, (value) => value, Object.is),
      ],
      mark,
      ({ tick, revision, result: picture }) => {
        if (picture.placed) arrivalTick ??= tick.value;
        history.push(owned({ ...picture, tick: tick.value, revision }));
      },
    ),
  );
  function innerSurface(wing: Placement, clear: boolean, kind: Glazing) {
    const wingFits = glass.contains(wing, wingWidth, wingHeight);
    return owned({
      wingFits,
      wingPrint: clear && wingFits ? glass.print(wing, kind) : undefined,
    });
  }
  let surface: ReturnType<typeof innerSurface> | undefined;
  const surfaceWatch = result(
    world.watch(
      [accepted(state, wingPose, samePlacement), ready, accepted(glazing)],
      innerSurface,
      ({ result: observed }) => {
        surface = observed;
      },
    ),
  );

  type Guard = Lifetime<typeof scope>;
  type Change =
    | { kind: "reversal"; guard: Guard; corrected: boolean }
    | { kind: "opening"; guard: Guard; reading: Aperture };
  let pending: Change | undefined;
  let reversed = false;
  let inspectedX: number | undefined;
  let proposedX: number | undefined;
  let proposedArea: number | undefined;
  let delivery: (DeliverySample & { readonly tick: number }) | undefined;
  const transfers: Advance["transfers"][number][] = [];
  const events: Advance["occurrences"][number][] = [];
  const contactCursor = result(world.subscribe(port));
  const stopAt = frame().member(stop.id);
  const bumperAt = frame().member(bumper.id);
  function reverse() {
    if (reversed || pending) throw Error("the reverse cue is already armed");
    const { x, vx } = pose("fixed");
    const ballisticX = x + vx * second;
    const [a, b, steerA, steerB, guard] = result(
      world.edit((draft) => {
        draft.set(amperes, -2);
        return [
          ...goals(draft, true),
          draft.connect(
            [
              {
                role: "proposal",
                accepts(reading: AssemblyFrame) {
                  inspectedX = pose("fixed", reading).x;
                  return inspectedX <= ballisticX;
                },
              },
            ] as const,
            { proposal: state },
          ),
          draft.queue(
            tickAt(time.tick.value + 5),
            "Turn off coil",
            amperes,
            () => 0,
          ),
        ] as const;
      }),
    );
    acceptGoals([a, b, steerA, steerB]);
    pending = { kind: "reversal", guard, corrected: false };
  }
  function correctGoal() {
    if (pending?.kind !== "reversal" || pending.corrected)
      throw Error("no uncorrected reversal");
    acceptGoals(result(world.edit((draft) => goals(draft, false))));
    pending = { ...pending, corrected: true };
  }
  function handle(report: Advance) {
    if (report.completed) {
      const tick = report.tick.value;
      delivery = owned({
        tick,
        receipts: Object.freeze(
          report.transfers.filter(
            (receipt) => receipt.interval.end.value === tick,
          ),
        ),
        occurrences: Object.freeze(
          report.occurrences.filter((event) => event.tick.value === tick),
        ),
      });
    }
    if (
      !report.accepted &&
      report.cause === "incompatible endpoint" &&
      pending?.kind === "reversal"
    )
      proposedX = inspectedX;
    transfers.push(...report.transfers);
    events.push(...report.occurrences);
    if (report.completed) {
      if (
        pending?.kind === "reversal" &&
        pending.corrected &&
        report.accepted
      ) {
        result(world.withdraw(pending.guard));
        pending = undefined;
        reversed = true;
      }
    }
    return report;
  }
  function openLeft() {
    const current = result(world.read(opening));
    return world.set(
      opening,
      owned({
        ...current,
        left: true,
        reading: glass.aperture(true, current.right),
      }),
    );
  }
  function openRight() {
    const current = result(world.read(opening));
    if (!current.left || current.right || pending)
      throw Error("the right shutter cannot be opened yet");
    const guard = result(
      world.connect(
        [
          {
            role: "measurement",
            accepts(proposed: typeof current) {
              proposedArea = proposed.reading.area;
              return !proposed.reading.clear;
            },
          },
        ] as const,
        { measurement: opening },
      ),
    );
    const reading = glass.aperture(true, true);
    const refused = world.set(
      opening,
      owned({ ...current, right: true, reading }),
    );
    if (refused.accepted) throw Error("the opening trial failed to refuse");
    pending = { kind: "opening", guard, reading };
    return refused;
  }
  function retry() {
    if (!pending) throw Error("no refused change to retry");
    if (pending.kind === "opening") {
      const { guard, reading } = pending;
      const acceptedOpening = world.edit((draft) => {
        draft.withdraw(guard);
        draft.set(opening, owned({ left: true, right: true, reading }));
      });
      if (acceptedOpening.accepted) pending = undefined;
      return acceptedOpening;
    }
    if (!pending.corrected) correctGoal();
    return handle(time.elapse(ms(0), 1));
  }
  function strike() {
    if (!result(world.read(arrival)) || !pose("wing").sleeping)
      throw Error("wait for the unforced wing to rest");
    return world.edit((draft) => {
      draft.submit(
        port,
        strikeSource,
        centreLoad(bodies.wing, "N s", 1),
        captureLoad,
      );
    });
  }
  function target(piece: Magnet) {
    for (const seat of [leftSeat, rightSeat]) {
      const reservation = result(world.claimAt(seat));
      if (
        reservation?.endpoints.some(
          (end) => end.role === "piece" && end.endpoint === slot[piece],
        )
      )
        return result(world.read(seat));
    }
    throw Error("a tile lost its destination");
  }
  function retained(goals: Goals) {
    const recorded = history.at(-1);
    if (!recorded || !surface) throw Error("missing accepted view of the sign");
    const current = {
      ...recorded,
      tick: time.tick.value,
      revision: world.revision,
    };
    const { amps } = current;
    const received = delivery?.tick === current.tick ? delivery : noDeliveries;
    return owned({
      ...current,
      amps,
      field: owned({
        gradient: gradient(0.2 * amps),
        softFlux: sampleFlux(layout, amps, current.tiles.soft.x, time.tick),
      }),
      ...surface,
      waiting: !current.placed,
      arrivalTick,
      reversed,
      pending: pending?.kind,
      proposedX,
      proposedArea,
      goals,
      receipts: received.receipts,
      occurrences: received.occurrences,
      backlog: time.backlog,
      remainder: time.remainder.decimal,
      sleeping: pieces.every((piece) => current.tiles[piece].sleeping),
    });
  }
  function read() {
    if (surfaceWatch.failure) throw surfaceWatch.failure.error;
    return retained(owned({ fixed: target("fixed"), soft: target("soft") }));
  }
  const costs = () =>
    owned({
      native: owned({ ...native }),
      poseReads,
      geometry: glass.counts(),
      fixedEvaluations,
      softEvaluations,
      steeringEvaluations,
      wingEvaluations,
    });
  function contactNames() {
    const names = new Map<BodyId, string>(
      pieces.map((piece) => [bodies[piece], piece]),
    );
    if (stopAt !== undefined) names.set(stopAt, "stop");
    if (bumperAt !== undefined) names.set(bumperAt, "wingBumper");
    return names;
  }
  return {
    world,
    state,
    port,
    bodies,
    wingClaim,
    wingSeat,
    read,
    retained,
    costs,
    contactCursor,
    contactNames,
    referenceScan,
    reverse,
    correctGoal,
    openLeft,
    openRight,
    retry,
    strike,
    advance: (hostMilliseconds: number, limit?: number) =>
      handle(time.elapse(ms(hostMilliseconds), limit)),
    tick: (ticks: number) => handle(time.advance(ticks)),
    rate: (value: number, hostMilliseconds?: number) =>
      handle(
        time.setRate(
          value,
          hostMilliseconds === undefined ? undefined : ms(hostMilliseconds),
        ),
      ),
    joinGlass: () => world.set(glazing, "joined"),
    history: () => history.slice(),
    transfers: () => transfers.slice(),
    contactHistory: () =>
      events.map((event) => ({ event, contact: contactOf(event) })),
    dispose: () => world.dispose(),
  };
}
