import {
  accepted,
  createTimedWorld,
  transmit,
  type Quantity,
} from "@promptctl/candymotion";
import {
  assembly,
  captureLoad,
  contactOf,
  loadRapier,
  type AssemblyFrame,
  type Body,
  type Pose,
} from "@promptctl/candymotion/rapier";
import { ms, step } from "./drive.js";
import {
  exposureView,
  type Exposure,
  type PresentationClock,
} from "./exposure-view.js";
import { result } from "./result.js";

function check(condition: unknown, explanation: string): asserts condition {
  if (!condition) throw Error(explanation);
}
function same(actual: unknown, expected: unknown, explanation: string) {
  check(JSON.stringify(actual) === JSON.stringify(expected), explanation);
}
function near(actual: number, expected: number) {
  check(
    Math.abs(actual - expected) < 1e-12,
    `expected ${expected}, got ${actual}`,
  );
}

class Frames implements PresentationClock {
  #instant = 0;
  #reads = 0;
  #id = 0;
  #queue = new Map<number, () => void>();
  now() {
    this.#reads++;
    return this.#instant;
  }
  get reads() {
    return this.#reads;
  }
  request(paint: () => void) {
    const id = ++this.#id;
    this.#queue.set(id, paint);
    return () => this.#queue.delete(id);
  }
  get pending() {
    return this.#queue.size;
  }
  get next() {
    return this.#queue.values().next().value;
  }
  paintAt(instant: number) {
    check(instant >= this.#instant, "presentation time went backwards");
    this.#instant = instant;
    const current = [...this.#queue.values()];
    this.#queue.clear();
    for (const draw of current) draw();
  }
}

interface Picture {
  readonly tick: number;
  readonly revision: number;
  readonly pose: Pose;
  readonly light: Quantity<"W/m²">;
}
interface Paint {
  readonly picture: Picture;
  readonly exposure: Exposure;
}
function shown(frames: readonly Paint[]) {
  const current = frames.at(-1);
  check(current, "no accepted picture was drawn");
  return current;
}

const fork = await loadRapier();
const light = transmit(
  { unit: "W/m²", value: 8 },
  { unit: "m", value: 0.01 },
  { unit: "1/m", value: Math.LN2 / 0.01 },
);
const tile: Body = {
  id: Symbol("Resting print"),
  x: 0,
  y: 2,
  shape: { kind: "box", halfWidth: 1, halfHeight: 0.5 },
  motion: { kind: "dynamic", density: 1 },
};
const shelf: Body = {
  id: Symbol("Shelf"),
  x: 0,
  y: -0.25,
  shape: { kind: "box", halfWidth: 6, halfHeight: 0.25 },
  motion: { kind: "fixed" },
};
function motion({ x, y, angle, vx, vy, spin, sleeping }: Pose) {
  return [x, y, angle, vx, vy, spin, sleeping];
}

type Mode = "clean" | "refused" | "two windows";
function run(mode: Mode) {
  let native = 0;
  const counted = {
    ...fork,
    World: class extends fork.World {
      override step(
        ...args: Parameters<(typeof fork.World)["prototype"]["step"]>
      ) {
        native++;
        return super.step(...args);
      }
    },
  };
  const world = createTimedWorld(Symbol("Flash over a resting tile"), step);
  const { time } = world;
  const [state, port] = result(
    world.edit((draft) =>
      assembly(draft, counted, {
        gravity: { x: 0, y: -10 },
        bodies: [tile, shelf],
      }),
    ),
  );
  const read = () => result(world.read(state));
  const id = read().member(tile.id);
  check(id, "missing live tile");
  function position(frame: AssemblyFrame) {
    const pose = frame.get(id!);
    check(pose, "missing accepted tile pose");
    return pose;
  }
  const occurrences = result(world.subscribe(port));
  const settling = time.advance(280);
  result(settling);
  const rest = position(read());
  const restedNative = native;
  check(rest.sleeping && !time.wake, "fixture did not settle");
  const oldContact = settling.occurrences.find((event) => {
    const contact = contactOf(event);
    return contact?.kind === "solved" && contact.began;
  });
  check(oldContact, "fixture has no independently recorded contact");
  const band = result(
    world.install(
      { id: Symbol("Interior light meter"), initial: light },
      (value) => value,
    ),
  );
  const acceptedLight = accepted(band, (irradiance) => irradiance, Object.is);
  const acceptedFrame = accepted(state, (frame) => frame, Object.is);
  const metered: Quantity<"W/m²">[] = [];
  const meter = result(
    world.watch(
      [acceptedLight],
      (irradiance) => irradiance,
      ({ result: reading }) => metered.push(reading),
    ),
  );
  const appointment = result(
    world.install({ id: Symbol("Next physical cue"), initial: 0 }),
  );
  result(
    world.edit((draft) => {
      draft.queue(
        { unit: "simulation tick", value: 581 },
        "Physical cue",
        appointment,
        () => 1,
      );
    }),
  );
  const deadline = () =>
    time.wake && [time.wake.tick.value, time.wake.delay.value];
  const originalDeadline = deadline();
  check(originalDeadline?.[0] === 581, "missing scheduled physical deadline");
  const restingTick = time.tick.value;
  const restingRevision = world.revision;
  let detachments = 0;
  function observe(show: (picture: Picture) => void) {
    const handle = result(
      world.watch(
        [acceptedFrame, acceptedLight],
        (frame, irradiance) => ({ pose: position(frame), light: irradiance }),
        ({ tick, revision, result: scene }) =>
          show(Object.freeze({ ...scene, revision, tick: tick.value })),
      ),
    );
    return {
      get failure() {
        return handle.failure;
      },
      unsubscribe() {
        detachments++;
        handle.unsubscribe();
      },
    };
  }
  function open(clock: PresentationClock, history: Paint[]) {
    return exposureView(
      observe,
      (picture, exposure) => {
        history.push({ picture, exposure });
      },
      clock,
    );
  }
  function restPaint(draw: Paint, reference: number) {
    near(draw.exposure.reference, reference);
    check(
      draw.picture.tick === restingTick &&
        draw.picture.revision === restingRevision &&
        draw.picture.pose === rest &&
        draw.picture.light === light,
      "presentation modified the accepted sample",
    );
  }
  function replayCadence(omitFlash: boolean) {
    const clock = new Frames();
    const a: Paint[] = [],
      b: Paint[] = [];
    const first = open(clock, a);
    const second = open(
      {
        request: (paint) => clock.request(paint),
        now() {
          throw Error("a neutral view selected elapsed presentation time");
        },
      },
      b,
    );
    clock.paintAt(0);
    restPaint(shown(a), 0.2);
    restPaint(shown(b), 0.2);
    check(
      clock.reads === 0,
      "an initial neutral draw selected presentation time",
    );
    first.flash();
    if (omitFlash) {
      clock.paintAt(1250);
      restPaint(shown(a), 0.05946035575013605);
    } else {
      for (const at of [70, 500, 760, 1000]) clock.paintAt(at);
      restPaint(shown(a), 0.05);
      check(shown(a).exposure.stops === -2, "unexpected darkened gain");
      clock.paintAt(1500);
    }
    check(
      b.length === 1 && Number(clock.pending) === 1,
      "flash scheduled the other view",
    );
    clock.paintAt(2000);
    restPaint(shown(a), 0.1);
    clock.paintAt(3000);
    restPaint(shown(a), 0.2);
    check(clock.pending === 0, "exposure recovery left a pending frame");
    const final = a.length;
    clock.paintAt(3800);
    check(a.length === final, "settled exposure redrew without a request");
    // A visible change outside the metered patch can ask for its own redraw.
    const afterRecovery = clock.reads;
    first.resize();
    second.resize();
    clock.paintAt(3800);
    restPaint(shown(a), 0.2);
    restPaint(shown(b), 0.2);
    check(
      clock.reads === afterRecovery,
      "a neutral resize selected presentation time",
    );
    check(
      b.length > 1 && Number(clock.pending) === 0,
      "independent repaint did not settle",
    );
    first.dispose();
    second.dispose();
  }

  const views =
    mode === "two windows"
      ? (() => {
          replayCadence(false);
          replayCadence(true);
          const clock = new Frames();
          const a: Paint[] = [],
            b: Paint[] = [];
          const original = open(clock, a),
            second = open(clock, b);
          clock.paintAt(0);
          original.flash();
          clock.paintAt(1500);
          restPaint(shown(a), 0.07071067811865477);
          const lastOld = a.length;
          const stale = clock.next;
          check(stale, "expected a pending recovery paint");
          original.dispose();
          stale();
          check(
            lastOld === a.length && clock.pending === 0,
            "an old view painted after disposal",
          );
          const restored = open(clock, a);
          clock.paintAt(1500);
          restPaint(shown(a), 0.2);
          check(
            shown(a).exposure.stops === 0 && b.length === 1,
            "replacement reused recovery history",
          );

          const fault = Error("Close-up output failed");
          let brokenCalls = 0,
            throwOnPaint = false;
          const failing = exposureView(
            observe,
            () => {
              brokenCalls++;
              if (throwOnPaint) throw fault;
            },
            clock,
          );
          clock.paintAt(1501);
          failing.flash();
          second.resize();
          check(
            Number(clock.pending) === 2,
            "both windows must have a deferred draw",
          );
          const beforeFault = detachments;
          throwOnPaint = true;
          clock.paintAt(1550);
          check(
            failing.failure?.error === fault &&
              detachments === beforeFault + 1 &&
              brokenCalls === 2,
            "a deferred draw fault did not end just its own observer",
          );
          check(
            b.length > 1 && Number(clock.pending) === 0,
            "fault blocked the other view or left its frame queued",
          );
          const failurePaints = brokenCalls;
          failing.resize();
          clock.paintAt(1600);
          check(
            brokenCalls === failurePaints && Number(clock.pending) === 0,
            "faulted view retained paint authority",
          );

          same(
            deadline(),
            originalDeadline,
            "presentation changed the physical deadline",
          );
          check(
            native === restedNative &&
              time.tick.value === restingTick &&
              world.revision === restingRevision,
            "a resting repaint advanced physical state",
          );
          return {
            clock,
            a,
            b,
            first: restored,
            second,
            failurePaints,
            broken: () => brokenCalls,
          };
        })()
      : undefined;

  const oldEvents = occurrences.read();
  check(
    oldEvents.some((event) => event === oldContact) &&
      occurrences.read().length === 0,
    "view lifetime consumed the independent accepted contact",
  );

  let offered: Pose | undefined;
  const guard = result(
    world.connect(
      [
        {
          role: "uncovered",
          accepts(frame: AssemblyFrame) {
            offered = position(frame);
            return offered.x < rest.x + 0.002;
          },
        },
      ] as const,
      { uncovered: state },
    ),
  );
  const strike = "Strike the resting tile";
  result(
    world.edit((draft) => {
      draft.submit(
        port,
        strike,
        {
          target: { id, accepts: "N s" },
          at: { frame: { local: id }, x: 0, y: 0 },
          x: { unit: "N s", value: 2 },
          y: { unit: "N s", value: 0 },
        },
        captureLoad,
      );
    }),
  );
  const beforeAttempt = world.revision;
  if (mode !== "clean") {
    const rejected = time.elapse(ms(15));
    check(
      !rejected.accepted &&
        rejected.cause === "incompatible endpoint" &&
        offered &&
        offered.x > rest.x + 0.002 &&
        native === restedNative + 1,
      "failure did not follow a real proposed native solve",
    );
    check(
      rejected.transfers.length === 0 &&
        rejected.occurrences.length === 0 &&
        world.revision === beforeAttempt &&
        time.tick.value === restingTick &&
        position(read()) === rest,
      "failed physics replaced the accepted scene",
    );
    same(
      [time.backlog, time.remainder.decimal],
      [1, "5"],
      "elapsed accounting changed on refusal",
    );
    if (views) {
      check(views.clock.pending === 0, "refused solve requested a paint");
      views.first.flash();
      views.clock.paintAt(2600);
      restPaint(shown(views.a), 0.05);
      check(
        shown(views.b).picture.pose === rest,
        "other view read the refused pose",
      );
    }
  }
  result(world.withdraw(guard));
  const acceptedStep = time.elapse(ms(mode === "clean" ? 15 : 0));
  result(acceptedStep);
  check(
    acceptedStep.completed === 1 &&
      time.tick.value === restingTick + 1 &&
      time.backlog === 0,
    "expected one accepted native interval",
  );
  same(time.remainder.decimal, "5", "retry consumed the retained remainder");
  check(
    acceptedStep.transfers.filter((entry) => entry.source === strike).length ===
      1 && position(read()).x > rest.x + 0.002,
    "accepted strike did not move the same live tile exactly once",
  );
  if (views) {
    const prior = views.b.length;
    views.clock.paintAt(2610);
    const after = shown(views.b);
    check(
      views.b.length === prior + 1 &&
        after.picture.tick === time.tick.value &&
        after.picture.revision === world.revision &&
        after.picture.pose === position(read()),
      "view did not paint the accepted retry once",
    );
    near(after.exposure.reference, 0.2);
    check(
      views.failurePaints === views.broken(),
      "accepted solve revived a faulted view",
    );
    views.first.dispose();
    views.second.dispose();
    check(views.clock.pending === 0, "disposing the view left a pending frame");
  }
  same(
    metered.map(({ value }) => value),
    [4],
    "flash reached the physical light meter",
  );
  check(!meter.failure, "lost the physical light meter");
  const report = {
    pose: motion(position(read())),
    tick: time.tick.value,
    transfers: acceptedStep.transfers.map(({ kind, source }) => [kind, source]),
    occurrences: acceptedStep.occurrences.map(({ payload, tick }) => [
      payload,
      tick.value,
    ]),
  };
  result(world.dispose());
  check(
    occurrences.read().at(-1)?.kind === "retirement",
    "contact cursor missed retirement",
  );
  return report;
}

const clean = run("clean");
same(run("refused"), clean, "retry changed the unattended physical trace");
same(run("two windows"), clean, "exposure changed the accepted physical trace");

// A view's selection can fail before its deferred paint runs.
const failureWorld = createTimedWorld(Symbol("Selected picture failure"), step);
const selected = result(failureWorld.install({ id: Symbol(), initial: 1 }));
const painting = new Frames();
const sourceFault = Error("The close-up picture is unavailable");
interface ChosenPicture {
  readonly choice: number;
}
function observeChoice(
  show: (picture: ChosenPicture) => void,
  refuse: boolean,
) {
  return result(
    failureWorld.watch(
      [accepted(selected)],
      (choice) => {
        if (refuse && choice === 2) throw sourceFault;
        return Object.freeze({ choice });
      },
      ({ result }) => show(result),
    ),
  );
}
function viewWithSelection(drawn: number[], refusePicture: boolean) {
  return exposureView<ChosenPicture>(
    (show) => observeChoice(show, refusePicture),
    ({ choice }) => {
      drawn.push(choice);
    },
    painting,
  );
}
const selectedA: number[] = [],
  selectedB: number[] = [];
const sourceA = viewWithSelection(selectedA, true);
const sourceB = viewWithSelection(selectedB, false);
painting.paintAt(0);
sourceA.flash();
result(failureWorld.set(selected, 2));
painting.paintAt(250);
same(selectedA, [1], "a faulted source repainted its old picture");
same(selectedB, [1, 2], "a peer's source fault blocked the accepted picture");
check(
  sourceA.failure?.error === sourceFault &&
    !sourceB.failure &&
    painting.pending === 0,
  "source fault left a pending exposure paint",
);
sourceA.resize();
check(painting.pending === 0, "a stopped source scheduled another paint");

const refusedOpen = exposureView(
  () => {
    throw sourceFault;
  },
  () => {
    throw Error("painted a refused view");
  },
  painting,
);
check(
  refusedOpen.failure?.error === sourceFault && painting.pending === 0,
  "failed observation attached a view",
);
// Plain Javascript can still return a Promise from an issued draw.
const observeReady = (show: (picture: ChosenPicture) => void) =>
  observeChoice(show, false);
let rejectedAfterPaint = false;
const deferredPaint = async () => {
  await Promise.resolve();
  rejectedAfterPaint = true;
  throw Error("delayed painter rejection");
};
if (false) {
  exposureView(
    observeReady,
    // @ts-expect-error A painter completes within its supplied opportunity.
    deferredPaint,
    painting,
  );
}
const asyncView: ReturnType<typeof viewWithSelection> = Reflect.apply(
  exposureView,
  undefined,
  [observeReady, deferredPaint, painting],
);
asyncView.flash();
const healthyBefore = selectedB.length;
sourceB.resize();
painting.paintAt(300);
check(
  asyncView.failure?.error instanceof TypeError &&
    !rejectedAfterPaint &&
    painting.pending === 0,
  "an asynchronous draw retained a live presenter",
);
check(
  selectedB.length === healthyBefore + 1 && !sourceB.failure,
  "an asynchronous draw stopped the healthy peer",
);
await new Promise((complete) => setTimeout(complete, 0));
check(
  rejectedAfterPaint,
  "the delayed painter never reached its rejected continuation",
);
asyncView.dispose();
sourceA.dispose();
sourceB.dispose();
refusedOpen.dispose();
result(failureWorld.dispose());
