import {
  accepted,
  sampleField,
  type Advance,
  type Transfer,
} from "@promptctl/candymotion";
import {
  captureLoad,
  contactOf,
  type Pose,
} from "@promptctl/candymotion/rapier";
import {
  check,
  failure,
  load,
  markMath,
  near,
  present,
  q,
  take,
  tick,
  worldPointAt,
} from "./measure.js";
import { fieldOf, grain } from "./particles.js";
import type { Rapier } from "./rigid-controls.js";
import {
  createStudy,
  solvedCarrierControl,
  stepMs,
  type StudyReading,
} from "./study.js";
import { variants, type Variant } from "./stock.js";

export type ReplayMode =
  | "headless"
  | "one"
  | "two"
  | "irregular"
  | "slow"
  | "rate change";
type Draw = {
  tick: number;
  revision: number;
  view: number;
  width: number;
  hue: string;
};
const same = (x: unknown, y: unknown, label: string) =>
  check(JSON.stringify(x) === JSON.stringify(y), label);
const coast = (p: Pose) => [p.x, p.y, p.angle, p.vx, p.vy, p.spin];

export type Playback = "normal" | "slow" | "switch";

export function replayStudy(
  rapier: Rapier,
  variant: Variant,
  mode: ReplayMode,
  quietTicks = 360_000,
  playback: Playback = mode === "slow"
    ? "slow"
    : mode === "rate change"
      ? "switch"
      : "normal",
  acceptImmediately = false,
) {
  const s = createStudy(rapier, variant, acceptImmediately);
  const { world, life } = s;
  const draws: Draw[] = [];
  const trace: unknown[] = [];
  const frames: StudyReading[] = [];
  const receipts: Record<string, unknown>[] = [];
  const checkpoints: Record<string, unknown> = {};
  const revisions: Array<{ kind: string; tick: number; revision: number }> = [];
  const physicalTrace = take(
    world.trace([], (change) => {
      revisions.push({
        kind: change.cause.kind,
        tick: change.tick.value,
        revision: change.revision,
      });
    }),
  );
  let width = 860,
    hue = "cerulean";
  const layouts =
    mode === "headless" || mode === "slow" ? 0 : mode === "two" ? 2 : 1;
  let views: ReturnType<typeof connectViews> = [];
  function connectViews() {
    return Array.from({ length: layouts }, (_, view) => {
      const draw = (frame: Pick<StudyReading, "tick" | "revision">) =>
        draws.push({
          tick: frame.tick,
          revision: frame.revision,
          view,
          width,
          hue,
        });
      const watch = take(
        world.watch(
          [accepted(s.rigid, (frame) => frame, Object.is)],
          (frame) => frame,
          (sample) => {
            if (
              mode !== "irregular" ||
              sample.tick.value % 7 === 0 ||
              views.length === 0
            ) {
              draw({ tick: sample.tick.value, revision: sample.revision });
            }
          },
        ),
      );
      return { draw, watch };
    });
  }
  function detach() {
    for (const view of views) {
      check(!view.watch.failure, "optional view failed");
      view.watch.unsubscribe();
    }
    views = [];
  }
  function append(report: Advance) {
    for (const t of report.transfers) {
      if (t.kind === "split") {
        for (const share of t.amount)
          life.name(
            share.binding,
            share.region === s.stock.left.id
              ? "hinge material account"
              : "marked material account",
          );
      }
      receipts.push(life.receipt(t));
    }
  }
  function pay(count: number) {
    const elapsed =
      count === 0
        ? q("host ms", 0)
        : present(
            world.time.delayUntil(tick(world.time.tick.value + count)),
            "clock delay",
          );
    // delayUntil gives zero if a backlog already covers the requested tick.
    const report = world.time.elapse(elapsed, count || undefined);
    const frame = s.snapshot();
    append(report);
    if (report.completed > 0) {
      frames.push(frame);
      trace.push(life.normalize(frame));
    }
    check(
      !physicalTrace.failure,
      `physical trace failed: ${String(physicalTrace.failure?.error)}`,
    );
    return report;
  }
  function advance(count: number, grouped = false) {
    const transfers: Transfer[] = [];
    const occurrences: Advance["occurrences"][number][] = [];
    const batch = grouped ? count : 1;
    for (let i = 0; i < count; i += batch) {
      const report = pay(batch);
      take(report);
      check(
        report.completed === batch,
        `incomplete ${batch}-tick advance at rate ${world.time.rate}`,
      );
      transfers.push(...report.transfers);
      occurrences.push(...report.occurrences);
    }
    return { transfers, occurrences };
  }
  const record = (label: string) => {
    const value = s.snapshot();
    checkpoints[label] = life.normalize(value);
    return value;
  };

  take(world.time.setRate(playback === "slow" ? 0.045 : 1));
  views = connectViews();
  record("initial");
  const restingField = advance(1);
  check(
    restingField.transfers.every((t) => !t.source.includes("acceleration")),
    "a cancelling field requested a physical delivery",
  );
  const cancelled = record("cancelled field").selection.sample;
  check(
    cancelled?.value.x.value === 0 && cancelled.sources.length === 2,
    "the cancelling reading must retain both sources",
  );
  s.commandUpper();
  const upper = advance(1);
  const supported = record("upper bridge failed");
  check(
    supported.bonds.length === 1 &&
      supported.carrier?.id === s.carrier &&
      supported.pin?.id === s.pin.id &&
      !supported.left &&
      !supported.right &&
      upper.occurrences.some((e) => e.payload === "upper bridge failed"),
    "one bridge must support the original carrier and mark",
  );
  check(
    upper.transfers.filter((t) => t.source === "upper bridge pull").length ===
      1,
    "upper pull not delivered once",
  );
  detach();
  const drawCut = draws.length;
  const attempted = pay(acceptImmediately ? 1 : 2);
  const prefix = record("refused prefix");
  let why: string | undefined;
  if (acceptImmediately) {
    take(attempted);
    check(
      s.proposals.length === 0,
      "clean control prepared the split before its tick",
    );
  } else {
    why = failure(attempted);
    check(
      why.includes("material destination") &&
        world.time.backlog === 1 &&
        s.proposals.length === 1 &&
        s.proposals[0]?.tick === 4,
      "refusal must keep one owed tick",
    );
  }
  check(
    attempted.completed === 1 &&
      attempted.tick.value === 3 &&
      prefix.pin?.id === s.pin.id &&
      prefix.carrier?.id === s.carrier &&
      prefix.bonds[0] === supported.bonds[0] &&
      !prefix.left &&
      !prefix.right &&
      s.read().canReceive(s.carrier) &&
      attempted.transfers.every((t) => t.interval.end.value === 3),
    "split attempt must retain the accepted prefix and original members",
  );
  check(draws.length === drawCut, "detached views painted a proposal");
  const refusalClock = {
    cause: why,
    backlog: world.time.backlog,
    completed: attempted.completed,
    remainder: world.time.remainder.decimal,
  };
  if (mode === "irregular") {
    views = connectViews();
    const forced = present(draws.at(-1), "forced prefix paint");
    check(
      forced.tick === 3 && forced.revision === prefix.revision,
      "forced paint showed the proposed split",
    );
    detach();
  }
  s.legalRetry();
  const acceptedSplit = pay(acceptImmediately ? 1 : 0);
  take(acceptedSplit);
  const split = record("accepted split");
  const left = present(split.left, "hinge piece"),
    right = present(split.right, "marked piece");
  check(
    acceptedSplit.completed === 1 &&
      acceptedSplit.tick.value === 4 &&
      Number(world.time.backlog) === 0 &&
      split.pin?.b.frame.local === left.id &&
      split.pin.id === s.pin.id &&
      split.carrier === undefined &&
      split.bonds.length === 0 &&
      left.id !== right.id &&
      Number(s.proposals.length) === (acceptImmediately ? 1 : 2),
    "zero-elapsed split must remap both material and pin",
  );
  const oldContact = present(
    split.contacts.find(
      (c) =>
        c.kind === "solved" && (c.from === s.carrier || c.to === s.carrier),
    ),
    "the split solve must include a real old-carrier contact",
  );
  check(
    (oldContact.from === s.roller || oldContact.to === s.roller) &&
      s.read().participated(s.carrier) &&
      !s.read().participated(left.id) &&
      !s.read().participated(right.id),
    "the contact belongs to the retiring carrier",
  );
  const prescribed = acceptedSplit.transfers.filter(
    (t) => t.source === "lower bridge pull",
  );
  const distributions = acceptedSplit.transfers.filter(
    (t) => t.kind === "split",
  );
  check(
    !world.read(s.stockAccount).accepted,
    "original stock account still live after distribution",
  );
  check(
    prescribed.length === 1 &&
      distributions.length === 1 &&
      acceptedSplit.occurrences.filter(
        (e) => e.payload === "lower bridge failed",
      ).length === 1,
    "one lower pull, one failure, one material distribution",
  );
  check(
    acceptedSplit.transfers.filter((e) => e.source === "retry correction")
      .length === 1 &&
      (acceptImmediately ||
        Math.abs(right.vx - present(s.proposals[0], "refused split").right.vx) >
          0.005),
    "the accepted input must change the prepared split on retry",
  );
  const staleCarrier = failure(
    world.edit((d) =>
      d.submit(
        s.loads,
        "retired carrier command",
        load(s.carrier, "N s", 1, 0, worldPointAt(0, 2.8)),
        captureLoad,
      ),
    ),
  );
  const shadow = solvedCarrierControl(rapier, variant);
  const centres = [s.stock.leftMass.centroid, s.stock.rightMass.centroid];
  const masses = [s.stock.leftMass, s.stock.rightMass];
  const predictedMasses = variant === "ring" ? [6, 6] : [7.5, 10.5];
  let px = 0,
    py = 0,
    angular = 0;
  for (const [i, piece] of [left, right].entries()) {
    const centre = centres[i]!,
      material = masses[i]!;
    const prediction = markMath(shadow.pose, centre.x, centre.y);
    near(material.mass, predictedMasses[i]!, 1e-12, "material mass prediction");
    near(piece.x, prediction.x, 2e-6, "piece centre x from evolved parent");
    near(piece.y, prediction.y, 2e-6, "piece centre y from evolved parent");
    near(piece.vx, prediction.vx, 2e-6, "piece inherits actual point vx");
    near(piece.vy, prediction.vy, 2e-6, "piece inherits actual point vy");
    near(piece.spin, shadow.pose.spin, 1e-6, "piece spin from evolved parent");
    const pxi = material.mass * piece.vx,
      pyi = material.mass * piece.vy;
    px += pxi;
    py += pyi;
    angular +=
      material.inertia * piece.spin +
      (piece.x - shadow.pose.x) * pyi -
      (piece.y - shadow.pose.y) * pxi;
  }
  near(
    px,
    s.stock.parentMass.mass * shadow.pose.vx,
    3e-5,
    "split linear momentum x",
  );
  near(
    py,
    s.stock.parentMass.mass * shadow.pose.vy,
    3e-5,
    "split linear momentum y",
  );
  near(
    angular,
    s.stock.parentMass.inertia * shadow.pose.spin,
    3e-5,
    "split angular momentum",
  );
  const mark = markMath(shadow.pose, s.stock.ink.x, s.stock.ink.y);
  near(split.mark.x, mark.x, 2e-6, "mark continuity x");
  near(split.mark.y, mark.y, 2e-6, "mark continuity y");
  checkpoints["split accounting"] = life.normalize({
    staleCarrier,
    evolvedParent: { ...shadow.pose, id: s.carrier },
    masses,
    px,
    py,
    angular,
    expectedAngular: s.stock.parentMass.inertia * shadow.pose.spin,
    oldContact,
    proposals: s.proposals.map((p) => ({
      ...p,
      left: coast(p.left),
      right: coast(p.right),
    })),
  });

  advance(3);
  const birth = s.checkBirth();
  const born = record("zero flight birth");
  const birthReceipt = present(
    receipts.find(
      (t) => t.source === "off-centre mark · external grain supply",
    ),
    "external supply booked in birth interval",
  );
  check(
    JSON.stringify(birthReceipt.interval).includes('"value":7'),
    "birth receipt tick",
  );
  const transitBefore = present(
    prefix.dust?.rows.find((row) => row.id === birth.transit?.id),
    "original advancing row",
  );
  near(
    present(birth.transit, "transit at birth").at.x - transitBefore.x,
    0.06,
    1e-12,
    "transit moved across birth",
  );
  advance(1);
  const firstFlight = record("first flight");
  const flying = present(
    grain(take(world.read(s.a)), 9),
    "newborn first flight",
  );
  check(
    flying.id === birth.entry.id && firstFlight.dust?.kg === born.dust?.kg,
    "supply withdrawal retired a donated row",
  );
  near(
    flying.at.x,
    birth.expected.x + (birth.expected.vx + 1) * 0.01,
    1e-10,
    "first flight x",
  );
  near(
    flying.at.y,
    birth.expected.y + birth.expected.vy * 0.01,
    1e-10,
    "first flight y",
  );
  checkpoints["birth independent calculation"] = life.normalize({
    ...birth,
    firstFlight: flying,
    externalKilograms: 1,
  });
  views = connectViews();
  if (layouts) {
    const returned = draws.slice(-layouts);
    check(
      returned.length === layouts &&
        returned.every(
          (d) => d.tick === 8 && d.revision === firstFlight.revision,
        ),
      "first returning view missed current stamp",
    );
  }
  const missed = s.reader.read().filter((e) => e.kind === "occurrence");
  check(
    missed.filter((e) => e.payload === "lower bridge failed").length === 1 &&
      s.reader.read().length === 0,
    "missed fact delivered more than once",
  );
  checkpoints["retained bridge facts"] = life.normalize(
    missed.map((e) => ({ ...e, evidence: s.opens.read(e) })),
  );

  if (playback === "switch") take(world.time.setRate(0.045));
  const pairGate = s.sendPair();
  if (!acceptImmediately) {
    const declinedPair = pay(1);
    const pairRefusal = failure(declinedPair);
    check(
      pairRefusal.includes("both proposed drifts") &&
        declinedPair.completed === 0 &&
        world.time.backlog === 1 &&
        declinedPair.transfers.length === 0 &&
        pairGate.proposals.length === 1,
      "the main pulse must refuse both proposed drifts",
    );
    const pairPrefix = record("refused pair prefix");
    same(
      [pairPrefix.dust, pairPrefix.peer],
      [firstFlight.dust, firstFlight.peer],
      "a refused pulse leaked drift to accepted rows",
    );
    pairGate.repair();
    checkpoints["refused pair evidence"] = {
      cause: pairRefusal,
      proposals: pairGate.proposals,
    };
  }
  const pairReport = pay(acceptImmediately ? 1 : 0);
  take(pairReport);
  check(
    pairReport.completed === 1 && pairReport.tick.value === 9,
    "main pulse did not pay exactly one tick",
  );
  const projected = { dustX: 0.006, peerX: 0.497 };
  same(
    pairGate.proposals,
    acceptImmediately ? [projected] : [projected, projected],
    "expected proposed drifts",
  );
  const pair = present(
    pairReport.transfers.find((t) => t.source === "cross-population pulse"),
    "primary live pair receipt",
  );
  check(
    pair.kind === "contribution" &&
      pair.from === s.bPair &&
      pair.to === s.aPair &&
      pair.receivers?.from !== pair.from &&
      pair.receivers?.to !== pair.to,
    "paired handle and owner identity must survive",
  );
  const a9 = present(
    grain(take(world.read(s.a)), 0),
    "dust after primary pulse",
  );
  const b9 = present(
    grain(take(world.read(s.b)), 0),
    "peer after primary pulse",
  );
  near(a9.at.x, 0.006, 1e-12, "10 ms dust pre-drift x");
  near(b9.at.x, 0.497, 1e-12, "10 ms peer pre-drift x");
  near(a9.velocity.xPerSecond, 0.6, 1e-12, "10 ms dust pulse");
  near(b9.velocity.xPerSecond, -0.3, 1e-12, "10 ms peer pulse");
  checkpoints["primary pair"] = life.normalize({ a9, b9 });
  const beforeCompact = s.dustRows.work.movedRows;
  checkpoints["lifetime reuse"] = life.normalize(s.recycleRow());
  check(
    s.dustRows.work.movedRows === beforeCompact + 1,
    "the custom layout did not compact",
  );

  advance(3);
  const startField = record("negative source withdrawn");
  advance(1);
  const afterField = record("first surviving acceleration");
  for (const key of ["dust", "peer"] as const) {
    const from = startField[key]?.rows[0],
      to = afterField[key]?.rows[0];
    check(from && to && from.id === to.id, "field delivered to wrong lifetime");
    near(
      to.vx - from.vx,
      variants[variant].push * 0.01,
      1e-11,
      "one selected world acceleration",
    );
    near(
      to.x - from.x,
      from.vx * 0.01 + (variants[variant].push * 0.01 ** 2) / 2,
      1e-11,
      "field integrated during drift",
    );
  }
  advance(12);
  const beforeRelease = record("before separate release");
  const released = present(beforeRelease.left, "piece before release");
  take(world.set(s.rigid, { kind: "release", id: s.pin.id }));
  const boundary = record("after separate release");
  same(
    coast(present(boundary.left, "piece after release")),
    coast(released),
    "separate release changed position or velocity",
  );
  check(
    boundary.tick === beforeRelease.tick && boundary.pin === undefined,
    "release is an accepted boundary edit",
  );

  const exits = advance(160 - world.time.tick.value);
  const exitTransfers = exits.transfers.filter(
    (t): t is Extract<Transfer, { kind: "exit" }> => t.kind === "exit",
  );
  check(
    exitTransfers.length === 2 &&
      new Set(exitTransfers.map((t) => t.from)).size === 2,
    "collect both independent owners",
  );
  const final = record("collection");
  check(
    final.dust === undefined && final.peer === undefined,
    "collected rows remain admitted",
  );
  const samples = frames.filter((f) => f.tick >= 13 && f.tick < 160);
  let crossed: { tick: number; x: number; vx: number } | undefined;
  let hadField = false;
  for (const [i, f] of samples.entries()) {
    const row = present(f.dust?.rows[0], "field transit row");
    const next = samples[i + 1]?.dust?.rows[0];
    if (!next) break;
    const selected = sampleField(
      fieldOf(variant, 1),
      worldPointAt(row.x, row.y),
      tick(f.tick),
    );
    if (selected) hadField = true;
    if (!selected && hadField && !crossed)
      crossed = { tick: f.tick, x: row.x, vx: row.vx };
    const ax = selected?.value.x.value ?? 0;
    near(
      next.x,
      row.x + row.vx * 0.01 + (ax * 0.01 ** 2) / 2,
      1e-10,
      "dust moves through finite field",
    );
    near(
      next.vx,
      row.vx + ax * 0.01,
      1e-10,
      "no field effect outside its range",
    );
  }
  check(
    hadField && crossed,
    "dust never crossed the end of the actual acceleration region",
  );
  checkpoints["field crossing"] = crossed;
  checkpoints["finite fan"] = [0.75, 1, 1.25, 0.75].map(
    (x) => +!!s.fanAt(x, 5.5),
  );

  let settling = 0;
  while (world.time.wake && settling < 600) {
    advance(1);
    settling++;
  }
  const rest = record("first rest");
  check(
    !world.time.wake &&
      rest.left?.sleeping &&
      rest.right?.sleeping &&
      rest.roller?.sleeping,
    "survivors did not settle on the support",
  );
  const floorContacts = frames
    .flatMap((f) => f.contacts)
    .filter((c) => c.from === s.floor || c.to === s.floor);
  for (const id of [left.id, right.id, s.roller]) {
    check(
      floorContacts.some(
        (c) => c.kind === "solved" && (c.from === id || c.to === id),
      ),
      "settled member has no actual floor contact",
    );
  }
  const beforeQuiet = { ...s.counts };
  const lastNativePose = coast(present(rest.right, "sleeping marked piece"));
  hue = "gold";
  width = 620;
  for (const view of views) view.draw(rest);
  advance(quietTicks, true);
  hue = "cerulean";
  const quiet = record("quiet gap");
  for (const view of views) view.draw(quiet);
  same(s.counts, beforeQuiet, "quiet elapsed host time triggered native work");
  same(
    coast(present(quiet.right, "still resting piece")),
    lastNativePose,
    "quiet time disturbed sleeping pose",
  );
  check(
    quiet.tick - rest.tick === quietTicks && !world.time.wake,
    "clock failed to account for quiet gap",
  );
  const unread = s.contactReader
    .read()
    .filter((event) => event.kind === "occurrence")
    .map((event) => ({
      tick: event.tick,
      contact: contactOf(event),
    }));
  check(
    unread.some((e) => e.contact?.kind === "solved") &&
      s.contactReader.read().length === 0,
    "unread contact through rest",
  );
  checkpoints["quiet kept unread contacts"] = {
    count: unread.length,
    lastTick: unread.at(-1)?.tick.value,
  };

  const sleeper = present(quiet.right, "strike target");
  take(
    world.edit((d) =>
      d.submit(
        s.loads,
        "wake marked piece",
        load(
          sleeper.id,
          "N s",
          0,
          s.stock.rightMass.mass * 1.2,
          worldPointAt(sleeper.x, sleeper.y),
        ),
        captureLoad,
      ),
    ),
  );
  check(world.time.wake !== undefined, "strike does not schedule a wake");
  const wakeReport = advance(1);
  const woken = record("wake first interval");
  check(
    woken.right?.id === sleeper.id &&
      !woken.right.sleeping &&
      woken.native.advances === quiet.native.advances + 1 &&
      wakeReport.transfers.some((t) => t.source === "wake marked piece"),
    "strike did not advance the same sleeper once",
  );
  near(
    present(woken.right, "woken piece").vy,
    1.2 - 9.81 * 0.01,
    0.03,
    "first wake interval velocity",
  );
  for (let n = 0; n < 600 && world.time.wake; n++) advance(1);
  const restedAgain = record("second rest");
  check(
    !world.time.wake && restedAgain.right?.sleeping,
    "marked piece did not rest again",
  );
  detach();
  physicalTrace.unsubscribe();
  const result = {
    variant,
    checkpoints,
    accepted: trace,
    revisions,
    receipts,
    refusal: {
      cause: why,
      backlog: refusalClock.backlog,
      completed: refusalClock.completed,
    },
    work: { native: { ...s.counts }, customRows: { ...s.dustRows.work } },
  };
  take(world.dispose());
  return {
    physical: result,
    presentation: { mode, playback, draws, refusalClock },
    viewFrames: frames,
    quietCheck: {
      restTick: rest.tick,
      quietTick: quiet.tick,
      counts: quiet.native,
      woken: coast(present(woken.right, "quiet control woken")),
    },
  };
}
