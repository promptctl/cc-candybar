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
  type DisplayOutcome,
  type DisplayOutput,
  type DisplayResources,
  type DisplaySurface,
  type DisplayedAction,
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

function gate<T = void>() {
  let open!: (value: T) => void;
  const until = new Promise<T>((resolve) => {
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
    world,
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
    actionAt(x: number) {
      const actionAtMark = displayAction(world, action, x);
      check(actionAtMark, "capture denied live command");
      return actionAtMark;
    },
    capture<V extends symbol>(view: V, x: number) {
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
            rule: { kind: "surface", action: this.actionAt(x) },
          },
        ],
      );
    },
    press<V extends symbol, Target>(
      output: DisplaySurface<
        Picture<V, typeof card, W>,
        PictureHit<typeof card, W>,
        Target
      >,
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

type CardSurface<V extends symbol> = DisplaySurface<
  Picture<V, typeof card, symbol>,
  PictureHit<typeof card, symbol>,
  Target
>;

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
  let reentrant: Promise<CardSurface<symbol>> | undefined;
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
      (device, { defer, lose }): Target => {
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
    submit() {
      board.draws.push(x);
      return "presented";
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

  function leaveSubmitted<V extends symbol>(
    surface: CardSurface<V>,
    board: Board,
    view: V,
    outcome: DisplayOutcome = "presented",
  ) {
    const started = gate();
    const finished = gate<DisplayOutcome>();
    let target!: Target;
    const drawn = draw(board, view, board.read() + 120);
    const presented = surface.present((using) => {
      target = using;
      return {
        picture: drawn.picture,
        submit() {
          started.open();
          return finished.until;
        },
      };
    });
    return {
      started,
      finish: (finalOutcome: DisplayOutcome = outcome) =>
        finished.open(finalOutcome),
      presented,
      get target() {
        return target;
      },
    };
  }

  const oldA = leaveSubmitted(a, left, viewA);
  const oldB = leaveSubmitted(b, right, viewB);
  await Promise.all([oldA.started.until, oldB.started.until]);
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
        return "presented";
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
    old.finish("presented");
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

  const unfinished = leaveSubmitted(newB, right, viewB, "discarded");
  await unfinished.started.until;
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
  unfinished.finish("discarded");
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

/**
 * Exercise discarded vs. out-of-order presented submissions on a live surface,
 * and compose an independent DisplayOutput alongside pictureSurface on one device.
 */
async function submissionOutcomesAndComposition() {
  const board = stage(Symbol("outcome world"));
  const released: string[] = [];
  let deviceAttempts = 0;
  const shared = displayDevice(
    ({ defer, lose }): Device => {
      const id = ++deviceAttempts;
      defer(() => {
        released.push(`device ${id}`);
      });
      return { id, lose };
    },
    (error) => {
      throw error;
    },
  );
  const view = Symbol("outcome surface");
  const openPicture = () =>
    shared.open(
      () => pictureSurface<typeof view, typeof card, symbol>(view),
      (device, { defer, lose }): Target => {
        defer(() => {
          released.push(`pic ${device.id}`);
        });
        return { ...device, loseSurface: lose };
      },
    );

  // An independent completed-output surface sharing only the DisplayOutput seam.
  const tileBrand = Symbol("tile frame");
  interface TileFrame<V extends symbol, W extends symbol> {
    readonly [tileBrand]: true;
    readonly view: V;
    readonly x: number;
    readonly action: DisplayedAction<W>;
  }
  type TileHit<W extends symbol> =
    | { readonly kind: "miss" }
    | { readonly kind: "tile"; readonly action: DisplayedAction<W> };

  function tileSurface<V extends symbol, W extends symbol>(
    tileView: V,
  ): DisplayOutput<TileFrame<V, W>, TileHit<W>> {
    const pending = new Map<symbol, TileFrame<V, W>>();
    let displayed: TileFrame<V, W> | undefined;
    let live = true;
    let generation = Symbol("tile generation");
    return {
      read() {
        return displayed;
      },
      submit(next) {
        if (!live || !next[tileBrand] || next.view !== tileView)
          throw Error("inactive tile surface");
        const ticket = Symbol("tile submission");
        pending.set(ticket, next);
        return ticket;
      },
      discard(ticket) {
        return pending.delete(ticket);
      },
      complete(ticket) {
        const next = pending.get(ticket);
        if (!live || !next) return false;
        pending.delete(ticket);
        displayed = next;
        return true;
      },
      pick(desktop) {
        if (!live || !displayed) return { kind: "miss" };
        if (desktop.x < displayed.x || desktop.x >= displayed.x + 20)
          return { kind: "miss" };
        const at = generation;
        const shown = displayed.action;
        return {
          kind: "tile",
          action: Object.freeze({
            activate(world, effect) {
              return live && generation === at
                ? shown.activate(world, effect)
                : { kind: "invalidated" as const, input: "pointer" as const };
            },
          } satisfies DisplayedAction<W>),
        };
      },
      dispose() {
        live = false;
        generation = Symbol("tile generation");
        displayed = undefined;
        pending.clear();
      },
    };
  }

  const tileView = Symbol("tile surface");
  const openTile = () =>
    shared.open(
      () => tileSurface<typeof tileView, symbol>(tileView),
      (device, { defer, lose }): Target => {
        defer(() => {
          released.push(`tile ${device.id}`);
        });
        return { ...device, loseSurface: lose };
      },
    );

  const [pic, tiles] = await Promise.all([openPicture(), openTile()]);
  equal(deviceAttempts, 1, "independent output types did not share one device");

  // 1. Discarded older submission must not replace B or retire the live surface.
  const gateA = gate<DisplayOutcome>();
  const startedA = gate();
  const presentA = pic.present(() => ({
    picture: board.capture(view, 0),
    submit() {
      startedA.open();
      return gateA.until;
    },
  }));
  await startedA.until;
  check(
    await pic.present(() => ({
      picture: board.capture(view, 60),
      submit: () => "presented",
    })),
    "picture B failed to present",
  );
  equal(pic.read()?.mapping.x, 60, "picture B did not display");
  gateA.open("discarded");
  equal(await presentA, false, "discarded submission reported presented");
  equal(pic.read()?.mapping.x, 60, "discarded A replaced displayed B");
  equal(board.press(pic, 100)(), undefined, "discarded A activated its hit");
  equal(
    board.press(pic, 160)(),
    "completed",
    "discarded A retired or broke B's hit",
  );
  equal(board.dispatched, 60, "B's hit dispatched wrong argument");

  // Invalid runtime outcome rejects without retiring the healthy surface or replacing B.
  const invalidOutcome = await refused(
    pic.present(() => ({
      picture: board.capture(view, 20),
      submit: () => undefined as unknown as DisplayOutcome,
    })),
  );
  check(invalidOutcome instanceof RangeError, "invalid outcome did not fail");
  equal(pic.read()?.mapping.x, 60, "invalid outcome changed displayed picture");

  // 2. Separate control: older submission that actually displays becomes authoritative.
  const gateC = gate<DisplayOutcome>();
  const startedC = gate();
  const presentC = pic.present(() => ({
    picture: board.capture(view, 10),
    submit() {
      startedC.open();
      return gateC.until;
    },
  }));
  await startedC.until;
  check(
    await pic.present(() => ({
      picture: board.capture(view, 40),
      submit: () => "presented",
    })),
    "picture D failed to present",
  );
  equal(pic.read()?.mapping.x, 40, "picture D did not display");
  gateC.open("presented");
  equal(await presentC, true, "presented older submission did not complete");
  equal(
    pic.read()?.mapping.x,
    10,
    "presented older submission did not display",
  );
  equal(
    board.press(pic, 110)(),
    "completed",
    "presented older submission could not be picked",
  );
  equal(
    board.dispatched,
    10,
    "presented older submission dispatched wrong arg",
  );

  // 3. Independent non-Picture output on the same device: type & runtime guard, discard, and device loss.
  let wrongSubmissions = 0;
  const wrongPicture = tiles.present(() => ({
    // @ts-expect-error Perspective Picture cannot be presented on a tile DisplayOutput.
    picture: board.capture(view, 0),
    submit() {
      wrongSubmissions++;
      return "presented";
    },
  }));
  check(
    (await refused(wrongPicture)) instanceof Error,
    "independent output accepted foreign picture",
  );
  equal(wrongSubmissions, 0, "foreign picture reached tile submission");

  const tileGate = gate<DisplayOutcome>();
  const tileStarted = gate();
  let tileTarget!: Target;
  const droppedTile = tiles.present((target) => {
    tileTarget = target;
    return {
      picture: {
        [tileBrand]: true,
        view: tileView,
        x: 0,
        action: board.actionAt(0),
      },
      submit() {
        tileStarted.open();
        return tileGate.until;
      },
    };
  });
  await tileStarted.until;
  check(
    await tiles.present(() => ({
      picture: {
        [tileBrand]: true,
        view: tileView,
        x: 50,
        action: board.actionAt(50),
      },
      submit: () => "presented",
    })),
    "second tile frame failed to present",
  );
  tileGate.open("discarded");
  equal(await droppedTile, false, "discarded tile reported presented");
  equal(tiles.read()?.x, 50, "discarded tile replaced displayed tile");
  const tileHit = tiles.pick({ x: 55, y: 0 });
  check(tileHit.kind === "tile", "displayed tile missed hit");
  equal(
    tileHit.action.activate(board.world, () => {}).kind,
    "completed",
    "displayed tile hit did not fire",
  );
  equal(board.dispatched, 50, "tile hit dispatched wrong argument");

  // Device loss invalidates both outputs immediately and holds resources through last use.
  const holdPic = gate<DisplayOutcome>();
  const holdPicStarted = gate();
  const inFlightPic = pic.present(() => ({
    picture: board.capture(view, 80),
    submit() {
      holdPicStarted.open();
      return holdPic.until;
    },
  }));
  await holdPicStarted.until;
  const lost = Error("shared device lost across output kinds");
  tileTarget.lose(lost);
  const [picEnd, tileEnd] = await Promise.all([pic.ended, tiles.ended]);
  check(
    picEnd.kind === "device" && picEnd.cause === lost,
    "picture surface missed shared loss",
  );
  check(
    tileEnd.kind === "device" && tileEnd.cause === lost,
    "tile surface missed shared loss",
  );
  equal(
    tileHit.action.activate(board.world, () => {}).kind,
    "invalidated",
    "lost tile surface kept hit authority",
  );
  check(released.includes("tile 1"), "idle tile surface not released");
  check(
    !released.includes("device 1"),
    "shared device released before picture submission settled",
  );
  holdPic.open("discarded");
  equal(await inFlightPic, false, "lost submission reported presented");
  equal(
    released.slice(-2).join(),
    "pic 1,device 1",
    "shared device released before last surface",
  );

  // Recovery reopens the tile surface on a fresh device generation.
  const recoveredTile = await openTile();
  equal(deviceAttempts, 2, "recovery did not open a new device");
  check(
    await recoveredTile.present(() => ({
      picture: {
        [tileBrand]: true,
        view: tileView,
        x: 70,
        action: board.actionAt(70),
      },
      submit: () => "presented",
    })),
    "recovered tile surface failed to present",
  );
  const recoveredHit = recoveredTile.pick({ x: 75, y: 0 });
  check(recoveredHit.kind === "tile", "recovered tile missed hit");
  equal(
    recoveredHit.action.activate(board.world, () => {}).kind,
    "completed",
    "recovered tile hit did not fire",
  );
  equal(board.dispatched, 70, "recovered tile dispatched wrong argument");
  recoveredTile.dispose();
  board.dispose();
  equal(
    released.slice(-2).join(),
    "tile 2,device 2",
    "recovered tile cleanup order",
  );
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
await submissionOutcomesAndComposition();
await hostHandoff();
