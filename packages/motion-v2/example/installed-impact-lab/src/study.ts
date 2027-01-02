import {
  accepted,
  skipContribution,
  ballistic,
  cohesion,
  createTimedWorld,
  directionalSource,
  discs,
  emitter,
  interactingFlight,
  linearDrag,
  locate,
  parallelFan,
  plateFrame,
  polyline,
  velocityField,
  wind,
  type Advance,
  type GrainId,
  type GrainRows,
  type GrainStream,
  type Lifetime,
  type Outcome,
  type Region,
  type SheetSeparation,
  type Spray,
} from "@promptctl/candymotion";
import {
  assembly,
  breakOnImpact,
  captureLoad,
  onCarrier,
  separating,
  type BodyImpulse,
  type Separation,
  loadRapier,
  sprayOnBreak,
  type BodyId,
  type ImpactResponse,
} from "@promptctl/candymotion/rapier";
import { asMark, mark, pane, stock, type XY } from "./geometry.js";

type Fork = Awaited<ReturnType<typeof loadRapier>>;
type Piece = { readonly key: symbol; readonly region: Region<typeof stock> };
type Response = {
  readonly break: ImpactResponse<symbol, typeof stock>;
  readonly spray?: Lifetime<symbol>;
};
export type PieceMark = Readonly<{ id: BodyId; at: XY }>;
export type Fan = Readonly<{
  at: XY;
  direction: readonly [number, number];
  enabled: boolean;
}>;
export type Settings = Readonly<{
  rating: number;
  direction: readonly [number, number];
  restitution: number;
  collisions: boolean;
  cohesion: boolean;
  pull: number;
  push: number;
  damping: number;
  fans: readonly [Fan, Fan];
}>;

export function take<T>(outcome: Outcome<T>): T {
  if (!outcome.accepted)
    throw Error(outcome.cause, {
      cause: "error" in outcome ? outcome.error : undefined,
    });
  return outcome.result;
}

const zero = { unit: "m/s²", value: 0 } as const;
const law = ballistic({
  frame: "world",
  x: zero,
  y: { unit: "m/s²", value: -9.81 },
});
const fixed = Symbol("fixed bracket");
const striker = Symbol("striker");
const mount = Symbol("pane mount");
const catchKey = Symbol("catch");
const fanIds = [Symbol("fan A"), Symbol("fan B")];
const initial: Settings = {
  rating: 1,
  direction: [0, 1],
  restitution: 0.65,
  collisions: true,
  cohesion: true,
  pull: 2,
  push: 4,
  damping: 0.4,
  fans: [
    { at: { x: 1, y: 1 }, direction: [1, 0], enabled: false },
    { at: { x: 7, y: 1 }, direction: [-1, 0], enabled: false },
  ],
};

function captureSettings(input: Settings): Settings {
  const nonnegative = [input.rating, input.pull, input.push, input.damping];
  const bearing = ([x, y]: readonly [number, number]) => {
    if (!Number.isFinite(x) || !Number.isFinite(y) || (!x && !y))
      throw Error("Choose a direction.");
    return Object.freeze([x, y] as const);
  };
  const fan = (f: Fan): Fan => {
    if (!Number.isFinite(f.at.x) || !Number.isFinite(f.at.y))
      throw Error("Choose a finite fan position.");
    return Object.freeze({
      at: Object.freeze({ x: f.at.x, y: f.at.y }),
      direction: bearing(f.direction),
      enabled: f.enabled,
    });
  };
  if (
    nonnegative.some((n) => !Number.isFinite(n) || n < 0) ||
    !Number.isFinite(input.restitution) ||
    input.restitution < 0 ||
    input.restitution > 1 ||
    typeof input.collisions !== "boolean" ||
    typeof input.cohesion !== "boolean"
  )
    throw Error("Choose nonnegative material values and a bounce from 0 to 1.");
  // [LAW:one-source-of-truth] The scene owns the settings it publishes to
  // physics and to readers; caller edits cannot change either after admission.
  return Object.freeze({
    rating: input.rating,
    direction: bearing(input.direction),
    restitution: input.restitution,
    collisions: input.collisions,
    cohesion: input.cohesion,
    pull: input.pull,
    push: input.push,
    damping: input.damping,
    fans: Object.freeze([fan(input.fans[0]), fan(input.fans[1])] as const),
  });
}

function sameFans(a: Settings["fans"], b: Settings["fans"]) {
  return a.every((f, i) => {
    const g = b[i]!;
    return (
      f.enabled === g.enabled &&
      f.at.x === g.at.x &&
      f.at.y === g.at.y &&
      f.direction[0] === g.direction[0] &&
      f.direction[1] === g.direction[1]
    );
  });
}

function fanOptions(fans: Settings["fans"]) {
  return {
    sources: fans.flatMap((fan, i) =>
      fan.enabled
        ? [
            {
              id: fanIds[i]!,
              field: velocityField(
                parallelFan(
                  directionalSource(
                    { frame: "world", ...fan.at },
                    fan.direction,
                  ),
                  0,
                  { unit: "m", value: 8 },
                  { unit: "m/s", value: 4 },
                ),
              ),
            },
          ]
        : [],
    ),
    response: linearDrag({ unit: "kg/s", value: 1 }),
    time: "steady" as const,
  };
}

// [LAW:one-way-deps] The alternate provider changes visitation order only.
export function reversedRows(rows: GrainRows): GrainRows {
  return {
    copy: () => reversedRows(rows.copy()),
    get: (id, into) => rows.get(id, into),
    put: (id, x, y) => rows.put(id, x, y),
    remove: (id) => rows.remove(id),
    visit(read) {
      const seen: Array<readonly [number, number, number]> = [];
      rows.visit((id, x, y) => seen.push([id, x, y]));
      for (const [id, x, y] of seen.reverse()) read(id, x, y);
    },
  };
}

/** One installed simulation. Views issue commands and read accepted frames;
 * the world owns the clock, identities and physical state. */
export function impactLab(
  fork: Fork,
  options: {
    region?: Region<typeof stock>;
    rows?: GrainRows;
    position?: XY;
    angle?: number;
    enclosure?: XY;
    surfaceDensity?: number;
  } = {},
) {
  const world = createTimedWorld(Symbol("Impact Lab"), {
    unit: "simulation ms",
    value: 10,
  });
  const region = options.region ?? pane();
  const donor = Symbol("pane");
  const centre = options.position ?? { x: 3.4, y: 2.1 };
  const walls = options.enclosure
    ? [-1, 1].flatMap((sign) => {
        const { x, y } = options.enclosure!;
        const wall = (
          dx: number,
          dy: number,
          halfWidth: number,
          halfHeight: number,
        ) => ({
          id: Symbol(),
          x: centre.x + dx,
          y: centre.y + dy,
          restitution: 0.6,
          shape: { kind: "box" as const, halfWidth, halfHeight },
          motion: { kind: "fixed" as const },
        });
        return [
          wall(sign * (x + 0.2), 0, 0.2, y + 0.4),
          wall(0, sign * (y + 0.2), x + 0.4, 0.2),
        ];
      })
    : [];
  const [assemblyState, loads] = take(
    world.edit((d) =>
      assembly(d, fork, {
        gravity: { x: 0, y: 0 },
        bodies: [
          ...walls,
          {
            id: donor,
            ...centre,
            angle: options.angle ?? 0,
            shape: { kind: "plate", region, metresPerUnit: 1 },
            motion: { kind: "dynamic", density: options.surfaceDensity ?? 1 },
          },
          {
            id: fixed,
            x: 0,
            y: 0,
            sensor: true,
            shape: { kind: "box", halfWidth: 0.01, halfHeight: 0.01 },
            motion: { kind: "fixed" },
          },
        ],
      }),
    ),
  );
  const frame = () => take(world.read(assemblyState));
  const root = frame().member(donor)!;
  const bracket = frame().member(fixed)!;
  let settings = captureSettings(initial);
  const pieces = new Map<BodyId, Piece>([[root, { key: donor, region }]]);
  const responses = new Map<BodyId, Response>();
  let pending: Separation<typeof stock> | undefined;
  let stream: { readonly control: GrainStream; readonly at: XY } | undefined;
  let last: Pick<Advance, "transfers" | "occurrences"> = {
    transfers: [],
    occurrences: [],
  };

  // [LAW:one-source-of-truth] All particle capabilities share one flight.
  const ports = take(
    world.edit((d) =>
      interactingFlight(
        d,
        Symbol("grains"),
        law,
        { mass: { unit: "kg", value: 1 } },
        options.rows,
      ),
    ),
  );
  const sparks = take(
    emitter(world, ports, {
      lifetime: { unit: "simulation ms", value: 2400 },
      limit: 180,
    }),
  );
  let air = take(wind(world, ports, fanOptions(settings.fans)));
  const contactOptions = (s: Settings) => ({
    radius: { unit: "m" as const, value: 0.055 },
    restitution: s.restitution,
  });
  const springOptions = (s: Settings) => ({
    spacing: { unit: "m" as const, value: 0.2 },
    reach: { unit: "m" as const, value: 0.65 },
    pull: { unit: "N/m" as const, value: s.pull },
    push: { unit: "N/m" as const, value: s.push },
    damping: { unit: "N s/m" as const, value: s.damping },
  });
  let contact: { stop: () => Outcome<unknown> } | undefined = take(
    discs(world, ports, contactOptions(settings)),
  );
  let spring: { stop: () => Outcome<unknown> } | undefined = take(
    cohesion(world, ports, springOptions(settings)),
  );

  function attach(
    id: BodyId,
    material: Region<typeof stock>,
    at: XY,
    kind: "pin" | "fasten",
    key: symbol,
  ) {
    const where = locate(material, asMark(at));
    if (where !== "material" && where !== "boundary")
      throw Error("Choose material or its boundary.");
    const pose = frame().get(id);
    if (!pose) throw Error("This piece has left the workbench.");
    const local = plateFrame(material, 1).on(id, asMark(at));
    const position = plateFrame(material, 1).world(asMark(at), pose);
    const a = { frame: { local: bracket }, x: position.x, y: position.y };
    take(
      world.set(
        assemblyState,
        kind === "pin"
          ? { kind, key, contacts: false, a, b: local }
          : { kind, key, contacts: false, a, b: local, angle: pose.angle },
      ),
    );
  }
  const preferred = mark(0.375, 1.625);
  const mountMark =
    locate(region, preferred) === "material"
      ? preferred
      : region.contours[0]![0]!;
  attach(root, region, mountMark, "pin", mount);

  function arm(id: BodyId, change = false, withSpray?: boolean) {
    const piece = pieces.get(id);
    if (!piece || !frame().get(id)) throw Error("Select a live piece first.");
    const previous = responses.get(id);
    // [LAW:one-source-of-truth] A published hit owns its pending split until
    // delivery, even if another strike or a setting change arrives meanwhile.
    if (previous && take(world.evaluate(previous.break.plan))) return;
    let response = previous?.break;
    if (!response || change) {
      if (response) take(world.edit((d) => response!.withdraw(d)));
      response = take(
        breakOnImpact(
          world,
          assemblyState,
          loads,
          id,
          piece.region,
          { unit: "N s", value: settings.rating },
          { kind: "through", direction: settings.direction },
        ),
      );
    }
    let spray = previous?.spray;
    if (withSpray === false && spray) {
      take(world.edit((d) => d.withdraw(spray!)));
      spray = undefined;
    } else if (withSpray && !spray) {
      spray = take(sprayOnBreak(world, sparks.grains, assemblyState, id, 8));
    }
    responses.set(id, { break: response, spray });
  }

  // [LAW:one-source-of-truth] Only a published successor proves a piece was
  // admitted by this split; a reused description cannot stand in for it.
  function successors(split: Separation<typeof stock>) {
    const accepted = frame();
    for (const part of split.division.parts) {
      const key = split.key(part.id);
      const child = accepted.successor(split, key);
      if (child) pieces.set(child, { key, region: part.region });
    }
    pieces.delete(split.carrier);
  }
  function sync() {
    const accepted = frame();
    if (pending && !accepted.get(pending.carrier)) {
      successors(pending);
      pending = undefined;
    }
    for (const [id, response] of responses) {
      if (accepted.get(id)) continue;
      const plan = take(world.evaluate(response.break.plan));
      if (plan) successors(plan.split);
      // The accepted successor now owns the geometry. Release the response's
      // captured carrier and split once the spray has consumed its record.
      take(world.edit((d) => response.break.withdraw(d)));
      responses.delete(id);
    }
  }
  function record(report: Advance) {
    if (report.completed)
      last = { transfers: report.transfers, occurrences: report.occurrences };
    sync();
    return report;
  }
  function configure(input: Settings) {
    const next = captureSettings(input);
    const old = settings;
    if (
      old.collisions !== next.collisions ||
      old.restitution !== next.restitution
    ) {
      if (contact) take(contact.stop());
      contact = undefined;
      try {
        if (next.collisions)
          contact = take(discs(world, ports, contactOptions(next)));
      } catch (error) {
        // A visitor may have overlapped grains while collisions were off.
        // Leave the accepted setting and flight usable after a refused install.
        if (old.collisions)
          contact = take(discs(world, ports, contactOptions(old)));
        throw Error(
          `${error instanceof Error ? error.message : error}. Separate overlapping grains or reset before enabling collisions.`,
        );
      }
    }
    if (
      old.cohesion !== next.cohesion ||
      old.pull !== next.pull ||
      old.push !== next.push ||
      old.damping !== next.damping
    ) {
      if (spring) take(spring.stop());
      spring = next.cohesion
        ? take(cohesion(world, ports, springOptions(next)))
        : undefined;
    }
    if (!sameFans(old.fans, next.fans)) take(air.set(fanOptions(next.fans)));
    settings = next;
    if (
      old.rating !== next.rating ||
      old.direction[0] !== next.direction[0] ||
      old.direction[1] !== next.direction[1]
    )
      for (const id of [...responses.keys()])
        if (frame().get(id)) arm(id, true);
  }
  function throwStriker(id: BodyId, at: XY, speed: number, withSpray = true) {
    if (!Number.isFinite(speed) || speed < 0)
      throw Error("Choose a nonnegative strike speed.");
    const piece = pieces.get(id);
    const pose = frame().get(id);
    if (!piece || !pose) throw Error("Select a live piece first.");
    const where = locate(piece.region, asMark(at));
    if (where !== "material" && where !== "boundary")
      throw Error("Strike a point on the material.");
    const target = plateFrame(piece.region, 1).world(asMark(at), pose);
    arm(id, false, withSpray);
    const previous = frame().member(striker);
    if (previous)
      take(world.set(assemblyState, { kind: "remove", id: previous }));
    take(
      world.set(assemblyState, {
        kind: "add",
        body: {
          id: striker,
          x: target.x,
          y: target.y + 0.55,
          shape: { kind: "box", halfWidth: 0.1, halfHeight: 0.1 },
          motion: { kind: "dynamic", density: 25, vy: -speed },
        },
      }),
    );
  }
  function kick(id: BodyId, local: XY, impulse: XY): BodyImpulse {
    return {
      target: { id, accepts: "N s" },
      at: { frame: { local: id }, ...local },
      x: { unit: "N s", value: impulse.x },
      y: { unit: "N s", value: impulse.y },
    };
  }
  function push(piece: PieceMark, impulse: XY) {
    const at = plateFrame(pieces.get(piece.id)!.region, 1).on(
      piece.id,
      asMark(piece.at),
    );
    take(
      world.edit((d) =>
        d.submit(loads, "push", kick(piece.id, at, impulse), captureLoad),
      ),
    );
  }
  function detach(result: SheetSeparation<typeof stock>) {
    const { division, motion } = result;
    const current = frame();
    if (pending || !current.canReceive(root, division.source))
      throw Error("Select the intact sheet first.");
    const split = onCarrier(root, division);
    const spray = take(
      sprayOnBreak(world, sparks.grains, assemblyState, root, 32),
    );
    // The accepted split, including one accepted on retry, makes the child
    // endpoints available to the following interval. Retire each kick on use.
    const submitted = world.edit((d) => {
      d.submit(loads, "split", separating(split), captureLoad);
      for (const { id, x, y, angular } of motion) {
        const key = split.key(id);
        const child = accepted(
          assemblyState,
          (frame) => {
            const body = frame.successor(split, key);
            if (!body) return undefined;
            const angle = frame.get(body)!.angle;
            return { body, angle };
          },
          (a, b) => a?.body === b?.body && a?.angle === b?.angle,
        );
        // Equal and opposite offsets one metre apart carry the couple.
        for (const side of [-1, 1]) {
          const vx = x / 2,
            vy = y / 2 + angular * side;
          d.contribute(
            loads,
            { source: "opening", decide: () => "finish" },
            ({ body, angle }: { body: BodyId; angle: number }) => {
              const c = Math.cos(angle),
                s = Math.sin(angle);
              return kick(
                body,
                { x: side / 2, y: 0 },
                { x: c * vx - s * vy, y: s * vx + c * vy },
              );
            },
            [0],
            [child],
            (body) => body ?? skipContribution,
            captureLoad,
          );
        }
      }
    });
    if (!submitted.accepted && spray) take(world.withdraw(spray));
    take(submitted);
    pending = split;
    take(record(world.time.advance(2)));
  }
  function catchPiece(id: BodyId, at: XY, kind: "pin" | "fasten") {
    const piece = pieces.get(id);
    if (!piece || !frame().get(id)) throw Error("Select a live piece first.");
    const where = locate(piece.region, asMark(at));
    if (where !== "material" && where !== "boundary")
      throw Error("Choose material or its boundary.");
    const previous = frame().connection(catchKey);
    if (previous)
      take(world.set(assemblyState, { kind: "release", id: previous.id }));
    attach(id, piece.region, at, kind, catchKey);
  }
  function release() {
    const caught = frame().connection(catchKey);
    if (caught)
      take(world.set(assemblyState, { kind: "release", id: caught.id }));
    const link = frame().connection(mount);
    if (link) take(world.set(assemblyState, { kind: "release", id: link.id }));
  }
  function joinPieces(
    first: PieceMark,
    second: PieceMark,
    kind: "pin" | "fasten",
  ) {
    if (first.id === second.id) throw Error("Choose two different pieces.");
    const accepted = frame();
    function endpoint({ id, at }: PieceMark) {
      const piece = pieces.get(id),
        pose = accepted.get(id);
      if (!piece || !pose) throw Error("Choose a live piece first.");
      const point = asMark(at),
        where = locate(piece.region, point);
      if (where !== "material" && where !== "boundary")
        throw Error("Choose material or its boundary.");
      return { local: plateFrame(piece.region, 1).on(id, point), pose };
    }
    const a = endpoint(first),
      b = endpoint(second);
    const previous = accepted.connection(catchKey);
    if (previous)
      take(world.set(assemblyState, { kind: "release", id: previous.id }));
    const ends = { key: catchKey, contacts: false, a: a.local, b: b.local };
    take(
      world.set(
        assemblyState,
        kind === "pin"
          ? { kind, ...ends }
          : {
              kind,
              ...ends,
              angle: b.pose.angle - a.pose.angle,
            },
      ),
    );
  }
  function source(at: XY, rate: number, spray?: Spray<"world">) {
    if (
      !Number.isFinite(rate) ||
      rate < 0 ||
      !Number.isFinite(at.x) ||
      !Number.isFinite(at.y)
    )
      throw Error("Choose a finite source position and nonnegative rate.");
    if (stream && stream.at.x === at.x && stream.at.y === at.y && rate > 0) {
      take(stream.control.setRate({ unit: "1/s", value: rate }));
      return;
    }
    if (stream) {
      take(stream.control.stop());
      stream = undefined;
    }
    if (rate > 0) {
      const location = { frame: "world" as const, ...at },
        frequency = { unit: "1/s" as const, value: rate };
      const control = take(
        spray
          ? sparks.sprayStream(location, frequency, spray)
          : sparks.stream(location, frequency),
      );
      stream = { control, at: Object.freeze({ x: at.x, y: at.y }) };
    }
  }
  function burst(at: XY, count = 12) {
    if (!count) return;
    // [LAW:one-source-of-truth] Disc births need distinct sites. A short
    // nozzle gives each requested grain room to enter the same flight.
    const half = count * 0.06;
    const path = polyline("world", [
      { id: Symbol(), at: { frame: "world", x: at.x - half, y: at.y } },
      { id: Symbol(), at: { frame: "world", x: at.x + half, y: at.y } },
    ]);
    take(sparks.along(path, count));
  }
  function snapshot() {
    const accepted = frame();
    const grains = take(world.read(ports[0]));
    const bodies = [...pieces].flatMap(([id, piece]) => {
      const pose = accepted.get(id);
      return pose ? [{ id, ...piece, pose }] : [];
    });
    const grainsShown: Array<{
      id: GrainId;
      x: number;
      y: number;
      vx: number;
      vy: number;
    }> = [];
    grains.visit((id, x, y) => {
      const v = grains.velocity(id)!;
      grainsShown.push({ id, x, y, vx: v.xPerSecond, vy: v.yPerSecond });
    });
    const hammer = accepted.member(striker);
    return {
      tick: world.time.tick.value,
      revision: world.revision,
      backlog: world.time.backlog,
      bodies,
      grains: grainsShown,
      hammer: hammer && accepted.get(hammer),
      hammerId: hammer,
      settings,
      emission: take(sparks.read()),
      ...last,
      wind: (id: GrainId) => grains.wind?.(id),
      mount: accepted.connection(mount),
      catch: accepted.connection(catchKey),
    };
  }
  return {
    world,
    assemblyState,
    ports,
    root,
    snapshot,
    configure,
    throwStriker,
    detach,
    push,
    catchPiece,
    joinPieces,
    release,
    source,
    burst,
    advance: (count: number) => record(world.time.advance(count)),
    elapse: (ms: number, limit = 8) =>
      record(world.time.elapse({ unit: "host ms", value: ms }, limit)),
    rate: (rate: number) => take(world.time.setRate(rate)),
    dispose: () => take(world.dispose()),
  };
}
