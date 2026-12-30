import {
  accepted,
  beginFront,
  bonded,
  connectedRoute,
  pointVelocity,
  regionId,
  skipContribution,
  worldPoint,
  type Quantity,
  type Step,
  type Tick,
} from "@promptctl/candymotion";
import {
  actuation,
  captureLoad,
  type Actuation,
  type AssemblyFrame,
  type Body,
  type BodyId,
} from "@promptctl/candymotion/rapier";
import { ms, step } from "./drive.js";
import { copy, expect, force, impulse, setup } from "./rapier-load.js";
import { result } from "./result.js";

const time = (value: number): Step => ({ unit: "simulation ms", value });
const tick = (value: number): Tick => ({ unit: "simulation tick", value });
const speed = (value: number): Quantity<"mm/s"> => ({ unit: "mm/s", value });
const mm = (value: number): Quantity<"mm"> => ({ unit: "mm", value });
const at = (local: BodyId, x = 0) => ({ frame: { local }, x, y: 0 });
const source = "Selected material opening";
const support = Symbol("Moving support");
const stencil = Symbol("Stencil");
const neighbor = Symbol("Independent stencil");
const linkKey = Symbol("Selected support");
const peerKey = Symbol("Independent support");

const near = regionId();
const baseLeft = regionId();
const baseRight = regionId();
const far = regionId();
const coatingStart = regionId();
const coatingEnd = regionId();
const middle = Symbol("bridge across the base");
const bridges = [
  { key: Symbol("left"), a: near, b: baseLeft, length: mm(4.5) },
  { key: middle, a: baseLeft, b: baseRight, length: mm(1) },
  { key: Symbol("right"), a: baseRight, b: far, length: mm(4.5) },
  { key: Symbol("coating"), a: coatingStart, b: coatingEnd, length: mm(6) },
];
const stock = bonded(
  [near, baseLeft, baseRight, far, coatingStart, coatingEnd],
  bridges,
);
const liveBridges = (graph: typeof stock) =>
  graph.bonds.map((bond) => ({
    a: bond.a,
    b: bond.b,
    length: bridges.find((bridge) => bridge.key === bond.key)!.length,
  }));

type Trial =
  | "fast"
  | "slow"
  | "edited"
  | "already armed"
  | "same interval"
  | "interrupted";
type FrontEdit =
  | { readonly kind: "interrupt"; readonly at: number }
  | {
      readonly kind: "retime";
      readonly at: number;
      readonly rate: number;
      readonly arrivalMs: number;
    };
interface TrialPlan {
  readonly initialRate: number;
  readonly opening?: number;
  readonly change?: FrontEdit;
}
const trials: Readonly<Record<Trial, TrialPlan>> = {
  fast: { initialRate: 100, opening: 10 },
  slow: { initialRate: 50, opening: 20 },
  edited: {
    initialRate: 100,
    opening: 16,
    change: { kind: "retime", at: 4, rate: 50, arrivalMs: 160 },
  },
  "already armed": {
    initialRate: 100,
    opening: 11,
    change: { kind: "retime", at: 9, rate: 50, arrivalMs: 110 },
  },
  "same interval": {
    initialRate: 100,
    opening: 10,
    change: { kind: "retime", at: 9, rate: 200, arrivalMs: 95 },
  },
  interrupted: { initialRate: 100, change: { kind: "interrupt", at: 4 } },
};
interface Appointment {
  readonly id: symbol;
  readonly opening: Tick;
}

function move(trial: Trial, veto = false) {
  const { initialRate, opening: requested, change } = trials[trial];
  const box = (id: symbol, x: number): Body => ({
    id,
    x,
    y: 0,
    sensor: true,
    shape: { kind: "box", halfWidth: 0.05, halfHeight: 0.05 },
    motion: { kind: "dynamic", density: 100, vx: 12 },
  });
  const { w, state, port, read } = setup([
    box(support, 0),
    box(stencil, 0.1),
    box(neighbor, -0.12),
  ]);
  const supportId = read().member(support)!;
  const member = read().member(stencil)!;
  const other = read().member(neighbor)!;
  result(
    w.set(state, {
      kind: "fasten",
      key: linkKey,
      a: at(supportId, 0.05),
      b: at(member, -0.05),
      angle: 0,
      contacts: false,
    }),
  );
  result(
    w.set(state, {
      kind: "fasten",
      key: peerKey,
      a: at(supportId, -0.05),
      b: at(other, 0.07),
      angle: 0,
      contacts: false,
    }),
  );
  const selected = read().connection(linkKey)!;
  const peer = read().connection(peerKey)!;
  const mark = selected.b;
  const openingLoad = actuation(force(member, mark, 0), selected);
  const markState = () => {
    const pose = read().get(member)!;
    if (pose.id !== member) throw Error("the stencil changed lifetime");
    return {
      x: worldPoint(pose, mark).x,
      y: worldPoint(pose, mark).y,
      vx: pointVelocity(pose, mark).xPerSecond,
      spin: pose.spin,
    };
  };

  let front = beginFront(
    connectedRoute(near, far, liveBridges(stock)),
    { kind: "time", at: time(0) },
    speed(initialRate),
  );
  const independent = beginFront(
    connectedRoute(coatingStart, coatingEnd, liveBridges(stock)),
    { kind: "time", at: time(0) },
    speed(50),
  );
  const choice: Appointment = Object.freeze({
    id: Symbol("Initial appointment"),
    opening: front.due(step)!,
  });
  const plan = result(
    w.install<Appointment | undefined>(
      { id: Symbol("Live appointment"), initial: choice },
      (value) => value,
    ),
  );
  const armed = result(
    w.install<symbol | undefined>({
      id: Symbol("Prepared appointment"),
      initial: undefined,
    }),
  );
  const [arm, coating] = result(
    w.edit((d) => {
      const first = choice;
      d.contribute(
        port,
        { source, decide: () => "once" },
        (load: Actuation) => load,
        [0, 1],
        [accepted(plan, (value) => value, Object.is), accepted(armed)],
        (active, prepared, interval) =>
          active &&
          active.id === prepared &&
          active.opening.value === interval.end.value
            ? openingLoad
            : skipContribution,
        captureLoad,
      );
      return [
        d.at(
          tick(first.opening.value - 1),
          "Prepare original opening",
          armed,
          () => first.id,
        ),
        d.emitAt(independent.due(step)!, "Read independent coating", "coating"),
        d.emitAt(tick(15), "Read independent pickup pass", "pickup"),
      ] as const;
    }),
  );
  const assay = () =>
    result(w.inspect()).scheduled.find((entry) => entry.owner === coating);
  const peerAppointment = assay();
  const boundary = change?.at ?? 0;
  if (change) {
    result(w.time.advance(boundary));
    const now = { kind: "tick" as const, tick: w.time.tick, step: w.time.step };
    const wasPrepared = result(w.read(armed)) === choice.id;
    expect(front.progress(now).value, boundary);
    if (
      wasPrepared !== (boundary === 9) ||
      (wasPrepared && w.withdraw(arm).accepted)
    )
      throw Error("wrong prior arm lifetime");
    if (change.kind === "interrupt") {
      const cut = stock.without(
        stock.bonds.find((bond) => bond.key === middle)!.id,
      );
      front = beginFront(
        connectedRoute(near, far, liveBridges(cut)),
        now,
        speed(100),
      );
      result(
        w.edit((d) => {
          d.withdraw(arm);
          d.set(plan, undefined);
        }),
      );
      if (front.due(step))
        throw Error("the cut stock still appointed an opening");
    } else {
      front = front.retime(now, speed(change.rate));
      expect(front.progress(now).value, boundary);
      if (front.due(time(1))?.value !== change.arrivalMs)
        throw Error("the recomputed appointment lost the physical arrival");
      const next = Object.freeze({
        id: Symbol("Recomputed appointment"),
        opening: front.due(step)!,
      });
      result(
        w.edit((d) => {
          if (!wasPrepared) d.withdraw(arm);
          d.set(plan, next);
          const prepare = next.opening.value - 1;
          if (prepare === now.tick.value) d.set(armed, next.id);
          else
            d.at(
              tick(prepare),
              "Prepare recomputed opening",
              armed,
              () => next.id,
            );
        }),
      );
    }
    if (
      assay()?.owner !== peerAppointment?.owner ||
      assay()?.tick.value !== peerAppointment?.tick.value
    )
      throw Error(
        "the selected route changed the independent coating appointment",
      );
  }
  if (front.due(step)?.value !== requested)
    throw Error("wrong selected release deadline");

  let opening: ReturnType<typeof markState> | undefined;
  let firstFree: typeof opening;
  let pickup: "free" | "mounted" | undefined;
  let coatingTick: number | undefined;
  let releaseCount = 0;
  for (let n = boundary + 1; n <= 21; n++) {
    const prior = read();
    const before = markState();
    const lateTrial = n === requested && trial === "already armed";
    let paid;
    if (lateTrial && veto) {
      let proposedOpening = false;
      const fence = result(
        w.connect(
          [
            {
              role: "assembly",
              accepts(frame: AssemblyFrame) {
                if (
                  !frame.connection(linkKey) &&
                  frame.connection(peerKey)?.id === peer.id
                )
                  proposedOpening = true;
                return !!frame.connection(linkKey);
              },
            },
          ] as const,
          { assembly: state },
        ),
      );
      const refused = w.time.elapse(ms(14));
      if (
        refused.accepted ||
        !proposedOpening ||
        read() !== prior ||
        refused.transfers.length ||
        w.time.tick.value !== n - 1 ||
        w.time.backlog !== 1 ||
        w.time.remainder.decimal !== "4"
      )
        throw Error(
          "late refusal leaked the proposed opening or lost its time",
        );
      result(w.withdraw(fence));
      paid = w.time.elapse(ms(0));
    } else paid = lateTrial ? w.time.elapse(ms(14)) : w.time.advance(1);
    result(paid);
    if (paid.tick.value !== n || read().connection(peerKey)?.id !== peer.id)
      throw Error("release changed the independent mounted stencil");
    const held = read().connection(linkKey);
    const transfers = paid.transfers.filter(
      (delivery) => delivery.source === source,
    );
    releaseCount += transfers.length;
    if (n === requested) {
      if (held || transfers.length !== 1 || !read().applied(openingLoad))
        throw Error("the selected support did not actually open exactly once");
      opening = markState();
      expect(opening.x - before.x, 0.12);
      expect(opening.vx, 12);
    } else {
      if (
        transfers.length ||
        ((!requested || n < requested) && held?.id !== selected.id)
      )
        throw Error(
          "a previously armed appointment released at the wrong interval",
        );
      if (requested && n === requested + 1) {
        firstFree = markState();
        expect(firstFree.x - before.x, 0.12);
        expect(firstFree.vx, 12);
      }
    }
    for (const occurrence of paid.occurrences) {
      if (occurrence.payload === "pickup") pickup = held ? "mounted" : "free";
      if (occurrence.payload === "coating") coatingTick = occurrence.tick.value;
    }
  }
  if (
    releaseCount !== (requested ? 1 : 0) ||
    coatingTick !== 12 ||
    pickup !== (requested && requested < 15 ? "free" : "mounted")
  )
    throw Error(
      "release, independent coating or pickup occurred at the wrong time",
    );
  if (requested) {
    result(
      w.edit((d) =>
        d.submit(
          port,
          "Peer strike",
          impulse(supportId, at(supportId), 2),
          copy,
        ),
      ),
    );
    result(w.time.advance(1));
    expect(read().get(supportId)!.vx, 13);
    expect(read().get(other)!.vx, 13);
    expect(markState().vx, 12);
  }
  const remainder = w.time.remainder.decimal;
  result(w.dispose());
  return { opening, firstFree, pickup, releaseCount, remainder };
}
for (const trial of [
  "fast",
  "slow",
  "edited",
  "same interval",
  "interrupted",
] as const)
  move(trial);
const clean = move("already armed");
const retried = move("already armed", true);
if (
  JSON.stringify(clean) !== JSON.stringify(retried) ||
  retried.remainder !== "4"
)
  throw Error(
    "the owed retry diverged from the uninterrupted physical release",
  );
