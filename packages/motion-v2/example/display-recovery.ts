import {
  Region,
  accepted,
  argumentContract,
  ballistic,
  createTimedWorld,
  displayAction,
  displayDevice,
  fadeAt,
  flight,
  installArgumentAction,
  picture,
  pictureSurface,
  presenter,
  type DisplayFrame,
  type DisplayReport,
  type DisplayResources,
  type DisplaySurface,
  type Picture,
  type PictureHit,
  type Quantity,
} from "@promptctl/candymotion";
import { result } from "./result.js";

function check(value: unknown, message: string): asserts value {
  if (!value) throw Error(message);
}

function equal<T>(actual: T, expected: T, message: string) {
  check(Object.is(actual, expected), message);
}

function gate() {
  let open!: () => void;
  const until = new Promise<void>((resolve) => {
    open = resolve;
  });
  return { open, until };
}

function refused<T>(attempt: Promise<T>) {
  return attempt.then(
    () => {
      throw Error("expected refusal");
    },
    (error: unknown) => error,
  );
}

function scheduleFrames() {
  const pending = new Set<() => void>();
  return {
    pending,
    schedule(draw: () => void) {
      pending.add(draw);
      return () => {
        pending.delete(draw);
      };
    },
    take() {
      const draw = pending.values().next().value;
      check(draw, "no requested opportunity");
      pending.delete(draw);
      return draw;
    },
  };
}

const hostMs = (value: number) => ({ unit: "host ms", value }) as const;
const px = (value: number): Quantity<"px"> => ({ unit: "px", value });
const card = Symbol("card coordinates");

function rectangle<F extends symbol>(
  frame: F,
  x: number,
  y: number,
  w: number,
  h: number,
) {
  return new Region(frame, [
    [
      { frame, x, y },
      { frame, x: x + w, y },
      { frame, x: x + w, y: y + h },
      { frame, x, y: y + h },
    ],
  ]);
}

const artwork = rectangle(card, -1, -1, 2, 2);
const face = {
  id: Symbol("dispatch card"),
  representation: card,
  domain: "face",
} as const;
const plane = {
  frame: card,
  origin: [0, 0, 4],
  u: [1, 0, 0],
  v: [0, 1, 0],
} as const;
const camera = {
  eye: [0, 0, 0] as const,
  viewport: { width: px(200), height: px(120), focalLength: px(100) },
};

function stage<W extends symbol>(scope: W) {
  const world = createTimedWorld(scope, { unit: "simulation ms", value: 10 });
  const mark = result(world.install({ id: Symbol(), initial: 0 }));
  const dispatch = result(world.install({ id: Symbol(), initial: -1 }));
  const zero = { unit: "m/s²", value: 0 } as const;
  const [moving] = result(
    world.edit((d) =>
      flight(d, Symbol(), ballistic({ frame: "world", x: zero, y: zero })),
    ),
  );
  result(
    world.set(moving, {
      kind: "emit",
      grains: [
        {
          number: 1,
          at: { frame: "world", x: 0, y: 0 },
          velocity: { frame: "world", xPerSecond: 2, yPerSecond: 0 },
        },
      ],
    }),
  );
  const grain = result(world.read(moving)).member(1)!;
  const action = result(
    world.edit(
      (d) =>
        [
          installArgumentAction(d, {
            contract: argumentContract((n: number) => n),
            name: "Send",
            available: true,
            effect: "dispatch",
            edit(edit, x) {
              edit.set(dispatch, x);
            },
          }),
        ] as const,
    ),
  )[0];
  let effects = 0;

  return {
    dispose() {
      result(world.dispose());
    },
    set(x: number) {
      result(world.set(mark, x));
    },
    read() {
      return result(world.read(mark));
    },
    observe(receive: (x: number) => void) {
      return result(
        world.watch(
          [accepted(mark)],
          (x) => x,
          (s) => receive(s.result),
        ),
      );
    },
    step() {
      result(world.time.elapse(hostMs(30)));
    },
    position() {
      return result(world.read(moving)).get(grain)?.x;
    },
    tick() {
      return world.time.tick.value;
    },
    draws: [] as number[],
    get effects() {
      return effects;
    },
    get dispatched() {
      return result(world.read(dispatch));
    },
    capture<V extends symbol>(view: V, x: number) {
      const actionAtMark = displayAction(world, action, x);
      check(actionAtMark, "capture denied live command");
      return picture(
        view,
        { x, y: 0, scale: 1 },
        rectangle(view, 0, 0, 200, 120),
        camera,
        [
          {
            face,
            plane,
            region: artwork,
            rule: { kind: "surface", action: actionAtMark },
          },
        ],
      );
    },
    press<V extends symbol, Target>(
      output: Projected<V, W, Target>,
      x: number,
    ) {
      const hit = output.pick({ x, y: 60 });
      const shown = hit.kind === "surface" ? hit.action : undefined;
      return () =>
        shown?.activate(world, () => {
          effects++;
        })?.kind;
    },
  };
}

type Board = ReturnType<typeof stage>;
interface Device {
  readonly id: number;
  readonly lose: DisplayResources["lose"];
}
interface Target extends Device {
  readonly loseSurface: DisplayResources["lose"];
}
type Projected<
  V extends symbol,
  W extends symbol,
  Native = Target,
> = DisplaySurface<
  Picture<V, typeof card, W>,
  PictureHit<typeof card, W>,
  Native
>;

function heldFrame<V extends symbol, W extends symbol, Native>(
  surface: Projected<V, W, Native>,
  picture: Picture<V, typeof card, W>,
) {
  const started = gate();
  const finished = gate();
  let target!: Native;
  let report!: DisplayReport;
  const presented = surface.present((using) => {
    target = using;
    return {
      picture,
      submit(presentation) {
        report = presentation;
        started.open();
        return { lastUse: finished.until };
      },
    };
  });
  return {
    started: started.until,
    finished,
    presented,
    get target() {
      return target;
    },
    get report() {
      return report;
    },
  };
}

async function recovery(twoWorlds: boolean, reverse: boolean) {
  const left = stage(Symbol("first world"));
  const right = twoWorlds ? stage(Symbol("other world")) : left;
  const boards = twoWorlds ? [left, right] : [left];
  const released: string[] = [];
  const cleanupErrors: unknown[] = [];
  const failure = Error("device initialization refused");
  const cleanupError = Error("one release reported an error");
  const acquisitionStarted = gate();
  const refuseAcquisition = gate();
  let attempts = 0;
  let reentrant: Promise<Projected<symbol, symbol>> | undefined;
  const shared = displayDevice(
    async ({ defer, lose }): Promise<Device> => {
      const id = ++attempts;
      defer(() => {
        released.push(`adapter ${id}`);
      });
      defer(() => {
        released.push(`pipeline ${id}`);
        if (id === 1) throw cleanupError;
        if (id === 2) reentrant = open(Symbol("reentrant"), "C");
      });
      if (id === 1) {
        acquisitionStarted.open();
        await refuseAcquisition.until;
        throw failure;
      }
      return { id, lose };
    },
    (error) => cleanupErrors.push(error),
  );
  const viewA = Symbol("left surface");
  const viewB = Symbol("right surface");
  const open = <V extends symbol>(view: V, name: string) =>
    shared.open(
      () => pictureSurface<V, typeof card, symbol>(view),
      (device, { defer, lose }) => {
        defer(() => {
          released.push(`${name} ${device.id}`);
        });
        return { ...device, loseSurface: lose };
      },
    );

  const requests = [refused(open(viewA, "A")), refused(open(viewB, "B"))];
  await acquisitionStarted.until;
  equal(attempts, 1, "concurrent opens started two devices");
  refuseAcquisition.open();
  for (const error of await Promise.all(requests))
    equal(error, failure, "lost common cause");
  equal(
    released.join(),
    "pipeline 1,adapter 1",
    "partial cleanup order and count",
  );
  equal(cleanupErrors[0], cleanupError, "cleanup error missing");

  const [a, b] = await Promise.all([open(viewA, "A"), open(viewB, "B")]);
  equal(attempts, 2, "retry must share one device");
  const draw = <V extends symbol>(
    board: Board,
    view: V,
    x = board.read(),
  ): DisplayFrame<Picture<V, typeof card, symbol>> => ({
    picture: board.capture(view, x),
    submit(report) {
      board.draws.push(x);
      report.displayed();
      return { lastUse: undefined };
    },
  });
  check(await a.present(() => draw(left, viewA)), "first left output");
  check(await b.present(() => draw(right, viewB)), "first right output");
  const pressA = left.press(a, 100);
  const pressB = right.press(b, 100);
  const rightDraws = right.draws.length;
  // @ts-expect-error A picture from the other view has a different mapping authority.
  const foreign = a.present(() => draw(right, viewB));
  check((await refused(foreign)) instanceof Error, "foreign picture accepted");
  equal(right.draws.length, rightDraws, "foreign picture reached submission");

  const surfaceFailure = Error("cannot attach another surface");
  equal(
    await refused(
      shared.open(
        () => pictureSurface(Symbol("bad fixture")),
        (_, { defer }) => {
          defer(() => {
            released.push("partial surface");
          });
          throw surfaceFailure;
        },
      ),
    ),
    surfaceFailure,
    "surface acquisition lost its own cause",
  );
  equal(released.at(-1), "partial surface", "partial surface escaped cleanup");
  equal(attempts, 2, "surface acquisition changed the shared device");
  const viewFault = Symbol("failing surface");
  const faulting = await open(viewFault, "F");
  equal(
    await faulting.present(() => ({
      picture: left.capture(viewFault, 0),
      submit() {
        throw surfaceFailure;
      },
    })),
    false,
    "failed submission changed displayed output",
  );
  const fault = await faulting.ended;
  check(
    fault.kind === "surface" && fault.cause === surfaceFailure,
    "failed submission lost its cause",
  );
  equal(
    released.at(-1),
    "F 2",
    "failed submission did not clean up its surface",
  );
  const badDraw = Error("view cannot prepare its paint");
  equal(
    await refused(
      a.present(() => {
        throw badDraw;
      }),
    ),
    badDraw,
    "draw failure lost",
  );
  equal(a.read()?.mapping.x, 0, "prepare failure discarded completed output");
  check(
    await b.present(() => draw(right, viewB)),
    "throwing draw blocked peer",
  );
  const failedObserver = left.observe(() => {
    throw badDraw;
  });
  equal(failedObserver.failure?.error, badDraw, "observer failure missing");

  const oldA = heldFrame(a, left.capture(viewA, 120));
  const oldB = heldFrame(b, right.capture(viewB, 120));
  await Promise.all([oldA.started, oldB.started]);
  equal(b.read()?.mapping.x, 0, "uncompleted submission changed input mapping");
  equal(oldA.target.id, oldB.target.id, "surfaces use different devices");
  oldA.target.loseSurface(surfaceFailure);
  const lossA = await a.ended;
  check(
    lossA.kind === "surface" && lossA.cause === surfaceFailure,
    "wrong surface loss",
  );
  equal(pressA(), "invalidated", "lost surface retained press authority");
  equal(pressB(), "completed", "surface loss disabled the peer's press");
  equal(right.dispatched, 0, "peer press lost its displayed mark");
  check(
    await b.present(() => draw(right, viewB)),
    "surface loss stopped its peer",
  );
  check(
    !released.includes("A 2"),
    "surface released while its submission used it",
  );

  const host = scheduleFrames();
  let queuedDraws = 0;
  const oldPresenter = presenter(host.schedule, (x: number) => {
    queuedDraws++;
    void b.present(() => draw(right, viewB, x));
  });
  const observer = right.observe((x) => oldPresenter.request(x));
  const retiredObserver = b.ended.then(() => {
    observer.unsubscribe();
    oldPresenter.dispose();
  });
  const queued = [...host.pending][0]!;
  const lost = Error("device lost during drawing");
  const finishOldDraw = gate();
  let obsoleteSubmissions = 0;
  const rejectOldDraw = gate();
  const rejectedDraw = b.present(async () => {
    await rejectOldDraw.until;
    throw Error("old backend aborted preparation");
  });
  const oldDraw = b.present(async (target) => {
    const previous = draw(right, viewB);
    target.lose(lost);
    await finishOldDraw.until;
    return {
      picture: previous.picture,
      submit() {
        obsoleteSubmissions++;
        return { lastUse: undefined };
      },
    };
  });
  const lossB = await b.ended;
  await retiredObserver;
  check(lossB.kind === "device" && lossB.cause === lost, "wrong device loss");
  equal(pressB(), "invalidated", "device loss retained press authority");
  equal(host.pending.size, 0, "old generation left a timer armed");
  for (const board of boards) {
    board.set(30);
    board.set(60);
    board.step();
    equal(board.tick(), 3, "presentation interrupted independent time");
    equal(board.position(), 0.06, "physical flight changed during device loss");
  }

  const [newA, newB] = await Promise.all([open(viewA, "A"), open(viewB, "B")]);
  equal(attempts, 3, "recovery did not share a new device");
  check(await newA.present(() => draw(left, viewA)), "left recovery refused");
  check(await newB.present(() => draw(right, viewB)), "right recovery refused");
  for (const old of reverse ? [oldB, oldA] : [oldA, oldB]) {
    equal(
      old.report.displayed(),
      false,
      "lost output accepted a late display report",
    );
    old.finished.open();
    equal(await old.presented, false, "completed obsolete submission");
    check(
      !released.includes("adapter 2"),
      "device was freed during the running draw",
    );
  }
  queued();
  equal(queuedDraws, 0, "canceled host callback ran after replacement");
  rejectOldDraw.open();
  equal(
    await rejectedDraw,
    false,
    "aborted preparation reported on the retired output",
  );
  finishOldDraw.open();
  equal(await oldDraw, false, "obsolete draw supplied a fresh submission");
  equal(
    obsoleteSubmissions,
    0,
    "native submission started after its surface lost authority",
  );
  const last = released.slice(-2).join();
  equal(last, "pipeline 2,adapter 2", "last user cleanup order and count");
  check(reentrant, "release did not open an independent surface");
  (await reentrant).dispose();
  equal(attempts, 3, "reentrant cleanup replaced the live device");
  equal(
    newB.read()?.mapping.x,
    60,
    "late output changed the recovered mapping",
  );
  equal(
    right.draws.at(-1),
    60,
    "backend did not paint the latest accepted mark",
  );
  check(
    !right.draws.includes(30),
    "reattachment replayed an intermediate edit",
  );
  equal(right.press(newB, 100)(), undefined, "old centre is still interactive");
  equal(pressB(), "invalidated", "recovery reactivated the old hit");
  equal(right.effects, 1, "painting replayed an action");
  equal(
    right.press(newB, 160)(),
    "completed",
    "latest output did not authorize a new hit",
  );
  equal(right.dispatched, 60, "new press used the old displayed mark");
  equal(right.effects, 2, "new press did not deliver exactly once");

  const unfinished = heldFrame(newB, right.capture(viewB, 120));
  await unfinished.started;
  for (const surface of reverse ? [newB, newA] : [newA, newB])
    surface.dispose();
  for (const board of reverse ? [...boards].reverse() : boards) board.dispose();
  check(
    released.includes("A 3"),
    "idle surface resources held by a peer's work",
  );
  check(
    !released.includes("B 3"),
    "retired surface freed its active submission",
  );
  check(
    !released.includes("adapter 3"),
    "disposing worlds freed the active submission",
  );
  unfinished.finished.open();
  equal(
    await unfinished.presented,
    false,
    "retired view displayed its pending submission",
  );
  equal(
    released.slice(-3).join(),
    "B 3,pipeline 3,adapter 3",
    "final use must release its surface before the shared device",
  );
  equal(
    new Set(released).size,
    released.length,
    "resource released more than once",
  );
}

async function displayOrder() {
  const world = Symbol("display order");
  const view = Symbol("overlapping submissions");
  const board = stage(world);
  const released: string[] = [];
  const shared = displayDevice(
    ({ defer }) => {
      defer(() => {
        released.push("device");
      });
    },
    () => {},
  );
  const surface = await shared.open(
    () => pictureSurface<typeof view, typeof card, typeof world>(view),
    (_, { defer }) => {
      defer(() => {
        released.push("surface");
      });
    },
  );
  const frame = (x: number) => heldFrame(surface, board.capture(view, x));
  const a = frame(0);
  const b = frame(60);
  await Promise.all([a.started, b.started]);
  equal(a.report.displayed(), true, "actual first display was refused");
  equal(
    board.press(surface, 100)(),
    "completed",
    "first display had no hit during native use",
  );
  equal(board.dispatched, 0, "first displayed hit used a different mark");
  equal(b.report.displayed(), true, "actual second display was refused");
  b.finished.open();
  equal(await b.presented, true, "completed display outcome missing");
  equal(
    a.report.displayed(),
    false,
    "duplicate display report revived an old ticket",
  );
  a.finished.open();
  equal(await a.presented, true, "first display was lost during final use");
  equal(
    board.press(surface, 100)(),
    undefined,
    "old last-use settlement restored its hit",
  );
  equal(
    board.press(surface, 160)(),
    "completed",
    "newer display lost its active hit",
  );
  equal(board.dispatched, 60, "newer displayed hit used a different mark");

  const delayed = frame(0);
  const immediate = frame(120);
  await Promise.all([delayed.started, immediate.started]);
  delayed.finished.open();
  await delayed.finished.until;
  equal(
    immediate.report.displayed(),
    true,
    "second presentation order refused",
  );
  immediate.finished.open();
  equal(await immediate.presented, true, "immediate display outcome missing");
  equal(
    surface.read()?.mapping.x,
    120,
    "report order did not set the visible picture",
  );
  equal(
    delayed.report.displayed(),
    true,
    "later presentation refused after backend release",
  );
  equal(await delayed.presented, true, "delayed display outcome missing");
  equal(
    surface.read()?.mapping.x,
    0,
    "genuinely later presentation was ignored",
  );

  const dropped = frame(90);
  await dropped.started;
  equal(dropped.report.discard(), true, "discard refused a pending frame");
  equal(
    dropped.report.displayed(),
    false,
    "discarded frame could still be displayed",
  );
  dropped.finished.open();
  equal(
    await dropped.presented,
    false,
    "discarded frame reported as displayed",
  );
  equal(surface.read()?.mapping.x, 0, "discard changed the current picture");

  const unreported = frame(50);
  await unreported.started;
  unreported.finished.open();
  await unreported.finished.until;
  surface.dispose();
  equal(
    released.join(),
    "surface,device",
    "pending display held released backend resources",
  );
  equal(
    await unreported.presented,
    false,
    "retired pending display never settled",
  );
  equal(
    unreported.report.displayed(),
    false,
    "late report reached a retired surface",
  );
  equal(board.effects, 2, "reports replayed a live command");
  board.dispose();
}

async function hostHandoff() {
  const host = scheduleFrames();
  const originalStart = 3000 - 25;
  let now = 3000;
  const paints: Array<{ age: number; opacity: number }> = [];
  const delayed = gate();
  const preferred = displayDevice(
    async () => {
      await delayed.until;
      throw Error("preferred output refused");
    },
    () => {},
  );
  const fallback = presenter(host.schedule, (start: number) => {
    const age = now - start;
    paints.push({ age, opacity: fadeAt(hostMs(age), hostMs(1000)).opacity });
  });
  const handoff = refused(
    preferred.open(
      () => pictureSurface(Symbol("preferred")),
      () => undefined,
    ),
  ).then(() => fallback.request(originalStart));
  equal(host.pending.size, 0, "handed off before refusal");
  now = 3500;
  delayed.open();
  check(await handoff, "fallback declined");
  now = 3517;
  host.take()();
  equal(paints[0]?.age, 542, "fallback restarted presentation time");
  equal(
    paints[0]?.opacity,
    0.45799999999999996,
    "fallback sampled the wrong fade",
  );
  fallback.request(originalStart);
  const canceled = [...host.pending][0]!;
  fallback.dispose();
  canceled();
  equal(host.pending.size, 0, "canceled handoff kept a timer");
  equal(paints.length, 1, "canceled handoff painted again");

  // The host returns its cancellation token only after retiring the view.
  const reentrant = scheduleFrames();
  let escaped!: () => void;
  const ending = presenter(
    (draw) => {
      escaped = draw;
      const cancel = reentrant.schedule(draw);
      ending.dispose();
      return cancel;
    },
    () => {
      throw Error("retired opportunity drew");
    },
  );
  ending.request(0);
  escaped();
  equal(
    reentrant.pending.size,
    0,
    "reentrant retirement leaked the host token",
  );
}

await recovery(false, false);
await recovery(true, true);
await displayOrder();
await hostHandoff();
