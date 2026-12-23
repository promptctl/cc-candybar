import type { Device, Frame, Impulse, Report, RichCommit, Stop, World } from "../../packages/motion/src/index";
import { frame } from "./motion-layout";
import { handClock } from "./runner";

declare const caller: Pick<typeof import("@promptctl/rich-js"), "RichText" | "FlexStrip" | "ColorDepth"> & {
  api: typeof import("../../packages/motion/src/index");
  observable: typeof import("mobx").observable;
  runInAction: typeof import("mobx").runInAction;
  observe: typeof import("../../packages/motion/src/mobx").observe;
  jobFeed(settings: { notify: boolean }): { complete(): void; connect(world: World<"job">): Stop };
};
const { api, observable, observe, runInAction, RichText, FlexStrip, ColorDepth } = caller;
const { motion, events, rich, follow, kick, material, signal, point, impulse } = api;

function check(ok: unknown, message: string): asserts ok {
  if (!ok) throw Error(message);
}
function near(actual: number, expected: number, why: string, epsilon = 1e-6) {
  check(Math.abs(actual - expected) < epsilon, why + " expected " + expected + ", got " + actual);
}
function panel(width = 360) {
  const root = document.body.appendChild(document.createElement("div"));
  root.style.cssText = "position:relative;width:" + width + "px;height:120px";
  return root;
}
function job(label: string, revision: number, cellWidth = 12, left = 20): RichCommit<"job"> {
  const content = new RichText(label, {
    style: revision === 1 ? "#ffffff on #153080" : "#ffffff on #109343",
    end: "",
  });
  const fit = FlexStrip.fit([{ key: "job" as const, content }], {
    maxWidth: 50,
    colorSystem: ColorDepth.TRUECOLOR,
  });
  return {
    state: "ready",
    selection: "jobs",
    revision,
    fit,
    geometry: { cellPx: [cellWidth, 24], originPx: [left, 16] },
    action: () => null,
  };
}
function momentum(image: Frame<"job">) {
  return image.pieces.reduce((sum, p) => sum + p.velocity[0] * p.mass, 0);
}

function broadcasts(device: Device) {
  const settings = observable({ notify: true, count: 1 });
  const feed = caller.jobFeed(settings);
  function mount(width: number, cellWidth: number) {
    const root = panel(width);
    const display = handClock(0);
    const readings: number[] = [];
    const fits = observe(() => {
      const value = settings.count;
      readings.push(value);
      return job("Build " + value, value, cellWidth);
    });
    const world = motion(rich(root, fits, display.clock), device, (w) =>
      w.use(follow("job"), material("job", { density: 1, cuts: [0.25] })),
    );
    display.turn(0);
    const stop = feed.connect(world);
    const shown: Frame<"job">[] = [];
    const off = world.presentation.subscribe(() => {
      const current = world.presentation.get();
      if (current.state === "current") shown.push(current.frame);
    });
    return {
      root,
      world,
      display,
      shown,
      stop,
      readings,
      close() {
        off();
        world.dispose();
        stop();
        root.remove();
      },
    };
  }
  const strip = mount(480, 10),
    dashboard = mount(960, 18);
  const detail = panel(900);
  const camera = strip.world.view(detail, 2);
  runInAction(() => {
    settings.count = 2;
    feed.complete();
    settings.count = 3;
    feed.complete();
  });
  const late = mount(320, 10);
  for (const host of [strip, dashboard]) {
    check(host.display.pending() === 1, "Expected one display wake");
    host.display.turn(0);
    check(
      host.shown.length === 1 && host.shown[0]!.revision === 3 && host.readings.join() === "1,3",
      "Intermediate or repeated label arrived " + host.readings + " frames " + host.shown.length,
    );
    const image = frame(host.world);
    near(momentum(image), 0.002, "A transaction lost or multiplied a push", 1e-8);
    near(image.pieces[0]!.velocity[0], image.pieces[1]!.velocity[0], "Cuts changed the push");
    const target = host.root.querySelector("canvas")!;
    const pixel = target.getContext("2d")!.getImageData(21, 17, 1, 1).data;
    check(pixel[1]! > pixel[2]!, "The accepted label still shows the old ink");
  }
  check(!late.display.pending() && momentum(frame(late.world)) === 0, "Replayed a previous push");
  const sample = frame(strip.world);
  camera.zoom(1.5);
  check(frame(camera).pieces === sample.pieces && frame(strip.world) === sample, "A camera advanced its world");
  strip.stop();
  feed.complete();
  strip.display.turn(0);
  dashboard.display.turn(0);
  late.display.turn(0);
  near(momentum(frame(strip.world)), 0.002, "Detached listener still ran", 1e-8);
  near(momentum(frame(dashboard.world)), 0.003, "Detaching a peer cancelled the surviving listener", 1e-8);
  near(momentum(frame(late.world)), 0.001, "Late listener missed a new input", 1e-8);
  runInAction(() => {
    settings.notify = false;
  });
  feed.complete();
  dashboard.display.turn(0);
  near(momentum(frame(dashboard.world)), 0.003, "The selected group stayed active", 1e-8);
  dashboard.display.turn(30);
  strip.display.turn(15);
  check(
    frame(camera).pieces === frame(strip.world).pieces &&
      frame(camera).simulatedSeconds < frame(dashboard.world).simulatedSeconds,
    "Cameras and layouts lost separate time ownership",
  );
  camera.dispose();
  detail.remove();
  strip.close();
  dashboard.close();
  late.close();
  runInAction(() => {
    settings.count++;
    settings.notify = true;
  });
  feed.complete();
  check(
    [strip, dashboard, late].every((h) => !h.display.pending() && h.readings.at(-1) === 3),
    "Disposed host still observes changes",
  );
}

function release(device: Device, reports: Report[]) {
  const root = panel();
  const display = handClock(0);
  const commits = signal(job("Upload", 1));
  const world = motion(rich(root, commits, display.clock), device, () => {});
  const turn = (ms = 0) => {
    display.turn(ms);
    return frame(world);
  };
  turn();
  const drive = signal(true);
  world.select(drive, (on) => (on ? [follow("job")] : []));
  const first = events<Impulse>(),
    second = events<Impulse>();
  const selection = signal(false);
  world.select(selection, (swap) => (swap ? [kick("job", second), follow("job")] : [kick("job", first)]));
  selection.set(true);
  check(
    reports.some(
      (r) => r.kind === "fault" && r.source === selection && r.error.message.includes("Duplicate follow"),
    ),
    "Conflict did not identify its source",
  );
  // [LAW:parse-dont-validate] An untyped producer can still send a plain
  // pair. The world must refuse it and keep the stream installed.
  Reflect.apply(first.emit, first, [[0.001, 0]]);
  check(reports.some((r) => r.kind === "fault" && r.source === first), "Unmeasured kick went unreported");
  first.emit(impulse(0.001, 0));
  second.emit(impulse(0.002, 0));
  near(momentum(turn()), 0.001, "Conflict leaked or replaced a kick", 1e-8);
  world.impulse("job", point(0.75, 0.1), impulse(0.0001, 0));
  turn(12);
  drive.set(false);
  // Releasing splits a tick at 12 ms. A paint at 37 ms only sees the
  // completed solver boundary at 4/120 s. The rest is still pending.
  const released = turn();
  const after = turn(25);
  near(released.simulatedSeconds, 0.012, "Release missed the date of the input");
  near(after.simulatedSeconds, 4 / 120, "Sampling moved the tick boundary");
  const loose = released.pieces[0]!;
  const falling = after.pieces[0]!;
  check(Math.abs(loose.spin) > 0.01, "Off-centre strike did not rotate");
  near(falling.spin, loose.spin, "Drive still damps spin");
  near(falling.velocity[0], loose.velocity[0], "Drive still damps travel");
  near(
    falling.velocity[1] - loose.velocity[1],
    9.81 * (after.simulatedSeconds - released.simulatedSeconds),
    "Drive still supports the body",
  );
  const old = momentum(frame(world));
  first.emit(impulse(0.001, 0));
  near(momentum(turn()), old + 0.001, "Drive release revoked the kick", 1e-8);
  commits.set(job("Upload now", 2));
  near(momentum(turn()), old + 0.001, "Released body lost momentum on resize", 1e-8);
  drive.set(true);
  for (let i = 0; i < 25 && display.pending(); i++) turn(60);
  check(!display.pending(), "Reattached control never settled");
  near(frame(world).pieces[0]!.centre[0], 0.08, "Reattached at the former layout");
  const sample = frame(world);
  turn(10000);
  check(frame(world) === sample, "Idle world kept painting");
  first.emit(impulse(0.001, 0));
  near(turn().simulatedSeconds, sample.simulatedSeconds, "Idle time moved the new impulse");
  world.dispose();
  root.remove();
}

function sharedDate(device: Device) {
  const root = panel(),
    display = handClock(0);
  let now = 0,
    stride = 0;
  const clock = { ...display.clock, performance: { now: () => (now += stride) } };
  const commits = signal(job("Upload", 1));
  const input = events<Impulse>();
  let detach: Stop;
  // Register the observer before either rule. Its edits affect only the
  // next occurrence, even when that occurrence is nested.
  input.listen((value) => {
    if (value[0] === 0.001) {
      // Changing registrations is a different command, hold the clock
      // while detaching and advance it for each read during emission.
      stride = 0;
      detach();
      stride = 12;
      input.emit(impulse(0.0005, 0));
    }
  });
  const world = motion(rich(root, commits, clock), device, (w) => w.use(follow("job")));
  display.turn(0);
  detach = world.use(kick("job", input));
  world.use(kick("job", input));
  stride = 12;
  input.emit(impulse(0.001, 0));
  stride = 0;
  display.turn(0);
  const image = frame(world);
  // First occurrence at 12 ms kicks twice. At 24 ms the surviving
  // listener kicks once. Three separate dates would yield 24 ms of travel.
  near(image.simulatedSeconds, 0.012, "One broadcast got separate dates");
  const control = panel(),
    ref = handClock(0);
  const compare = motion(rich(control, commits, ref.clock), device, (w) => w.use(follow("job")));
  ref.turn(0);
  compare.impulse("job", point(0.5, 0.5), impulse(0.002, 0));
  ref.turn(12);
  compare.impulse("job", point(0.5, 0.5), impulse(0.0005, 0));
  ref.turn(0);
  near(momentum(image), momentum(frame(compare)), "Reentrant delivery changed listeners or dates", 1e-8);
  compare.dispose();
  control.remove();
  world.dispose();
  root.remove();
}

function handoff(device: Device) {
  const root = panel(), display = handClock(0);
  const world = motion(rich(root, signal(job("Upload", 1)), display.clock), device, () => {});
  const pin = world.use(api.hold("job")), flight = world.use();
  display.turn(0);
  const kicks = events<Impulse>();
  const hit = api.strike("job", point(0.5, 0.5), impulse(0.0001, 0));
  const seen: string[] = [];
  const off = world.presentation.subscribe(() => {
    const { state } = world.presentation.get();
    seen.push(state);
    if (state === "pending" && seen.length === 1) {
      kicks.emit(impulse(0.001, 0));
      world.commit(hit);
    }
  });
  // [LAW:behavior-not-structure] In isolation the strike hits a pin and
  // the new drive conflicts. Only the complete handoff permits both.
  world.commit(hit, hit, api.replace(flight, api.free("job"), kick("job", kicks)), api.replace(pin));
  display.turn(0);
  off();
  check(seen.join() === "pending,current", "Handoff published an intermediate outcome " + seen);
  near(momentum(frame(world)), 0.0013, "Lost a strike, the new kick or the observer's edit", 1e-8);
  const detach = world.presentation.subscribe(() => {
    if (world.presentation.get().state !== "pending") return;
    world.commit(api.replace(flight, api.free("job"), kick("job", kicks)));
    kicks.emit(impulse(0.0002, 0));
  });
  world.commit(api.replace(flight, api.free("job")));
  detach();
  display.turn(0);
  near(momentum(frame(world)), 0.0015, "A retired listener repeated the reconnected kick", 1e-8);
  const history = world.record({ seconds: 1 });
  const release = world.commit(api.replace(flight));
  const take = world.commit(api.replace(pin, api.hold("job")));
  display.turn(0);
  const before = frame(world);
  try {
    history.undo(release);
    throw Error("A second drive took ownership without a release");
  } catch (error) {
    if (!(error instanceof api.HistoryConflict)) throw error;
    check(error.target === "job" && error.dependent === take && frame(world) === before,
      "Drive conflict lost the dependent edit or changed the live frame");
    history.undo(error.dependent);
    history.undo(release);
  }
  world.commit(hit);
  history.dispose();
  world.dispose();
  root.remove();
}

function replaceInputs(device: Device, reports: Report[]) {
  function source() {
    const value = signal(0.2);
    let listeners = 0;
    const friction = {
      ...value,
      subscribe(refresh: Stop) {
        const stop = value.subscribe(refresh);
        listeners++;
        return () => { listeners--; stop(); };
      },
    };
    const pushes = events<Impulse>();
    return { friction, pushes, listeners: () => listeners };
  }
  const root = panel(), display = handClock(0);
  const world = motion(rich(root, signal(job("Upload", 1)), display.clock), device, w => w.use(follow("job")));
  const old = source(), next = source();
  const inputs = world.use(kick("job", old.pushes), api.solid("job", { friction: old.friction, restitution: 0 }));
  display.turn(0);
  const history = world.record({ seconds: 1 });
  const before = frame(world), pending = display.pending();
  const incoming = kick("job", next.pushes);
  const offline = {
    get: () => 0,
    subscribe(): never { throw Error("Restitution offline"); },
  };
  const staged = {
    get: next.friction.get,
    subscribe(refresh: Stop) {
      const stop = next.friction.subscribe(refresh);
      return () => { stop(); throw Error("Cleanup failed"); };
    },
  };
  try {
    world.commit(api.replace(inputs, incoming, api.solid("job", { friction: staged, restitution: offline })));
    throw Error("Accepted an unavailable reading");
  } catch (error) {
    if (!(error instanceof api.MotionError) || !error.message.includes("Restitution offline")) throw error;
  }
  check(reports.some(r => r.kind === "fault" && r.source === staged && r.error.message.includes("Cleanup failed")),
    "Staged cleanup failure went unreported");
  check(frame(world) === before && display.pending() === pending, "A refused subscription invalidated the display");
  function probe(active: typeof old, expected: number) {
    check(active.listeners() === 1 && old.listeners() + next.listeners() === 1, "Lost or leaked a reading");
    old.pushes.emit(impulse(0.0001, 0));
    next.pushes.emit(impulse(0.001, 0));
    display.turn(0);
    near(momentum(frame(world)), expected, "Wrong stream received a kick", 1e-8);
  }
  probe(old, 0.0001);
  const swap = world.commit(api.replace(inputs, incoming, api.solid("job", { friction: next.friction, restitution: 0 })));
  probe(next, 0.0011);
  old.friction.set(0.7);
  try {
    history.undo(swap);
    throw Error("Reconnected an input with a different live value");
  } catch (error) {
    if (!(error instanceof api.MotionError)) throw error;
    check(next.listeners() === 1 && old.listeners() === 0, "Refused Undo leaked a subscription");
  }
  old.friction.set(0.2);
  // [LAW:no-ambient-temporal-coupling] Undo changes the next delivery.
  // Kicks already received remain independent inputs at their original date.
  history.undo(swap);
  probe(old, 0.0012);
  history.redo(swap);
  probe(next, 0.0022);
  next.friction.set(-1);
  check(reports.some(r => r.kind === "fault" && r.source === next.friction), "Replacement reading stopped updating");
  world.commit(api.replace(inputs));
  check(!old.listeners() && !next.listeners(), "Removing the rules retained a reading");
  next.pushes.emit(impulse(0.001, 0));
  display.turn(0);
  near(momentum(frame(world)), 0.0022, "Removed kick remained connected", 1e-8);
  history.dispose();
  world.dispose();
  root.remove();
}

function recordedInputs(device: Device) {
  const root = panel(), other = panel(), display = handClock(0);
  const app = observable({ released: false });
  const released = observe(() => app.released), pushes = events<Impulse>();
  const choices: boolean[] = [];
  let deliveries = 0;
  const off = pushes.listen(() => { deliveries++; });
  function mount(host: HTMLElement) {
    return motion(rich(host, signal(job("Upload", 1)), display.clock), device, w =>
      w.select(released, free => {
        choices.push(free);
        return free ? [api.free("job"), kick("job", pushes)] : [follow("job")];
      }));
  }
  // [LAW:behavior-not-structure] The peer lives through both edits without
  // ever rewinding. Redo must reach the same pose at the same instant.
  const world = mount(root), peer = mount(other);
  display.turn(0);
  const history = world.record({ seconds: 0.025 });
  const launch = api.strike("job", point(0.5, 0.5), impulse(0.001, 0));
  const first = world.commit(launch);
  const release = history.retain(first);
  peer.commit(launch);
  display.turn(17);
  runInAction(() => { app.released = true; });
  const push = impulse(0.0002, 0);
  pushes.emit(push);
  pushes.emit(push);
  display.turn(18);
  history.undo(first);
  display.turn(0);
  near(momentum(frame(world)), 0.0004, "Undo lost the release or repeated a push", 1e-8);

  const nudge = api.strike("job", point(0.25, 0.5), impulse(0, 0.0003));
  world.commit(nudge);
  peer.commit(nudge);
  display.turn(12);
  history.redo(first);
  display.turn(0);
  const restored = frame(world), uninterrupted = frame(peer);
  near(restored.simulatedSeconds, uninterrupted.simulatedSeconds, "Redo lost elapsed physical time");
  check(Math.abs(restored.pieces[0]!.spin) > 0.01 && JSON.stringify(restored.pieces) === JSON.stringify(uninterrupted.pieces),
    "Redo changed the flight or lost the edit made after Undo");
  check(choices.join() === "false,false,true,true" && deliveries === 2,
    "Replay repeated an application choice or broadcast");

  release();
  try {
    history.undo(first);
    throw Error("An unretained edit survived beyond the recording window");
  } catch (error) {
    if (!(error instanceof api.MotionError) || error instanceof api.HistoryConflict) throw error;
  }
  check(frame(world) === restored, "An expired edit disturbed the displayed frame");
  pushes.emit(push);
  display.turn(0);
  near(momentum(frame(world)), momentum(restored) + push[0], "Redo lost the live selector's route", 1e-8);
  history.dispose();
  off();
  world.dispose();
  peer.dispose();
  root.remove();
  other.remove();
}

function refuses(run: () => void, why: string) {
  try {
    run();
  } catch (error) {
    if (error instanceof api.MotionError) return;
    throw error;
  }
  throw Error(why);
}

function checkpointInputs(device: Device) {
  const root = panel(), other = panel(), display = handClock(0);
  const commits = signal(job("Upload", 1)), friction = signal(0.2), pushes = events<Impulse>();
  const surface = api.solid("job", { friction, restitution: 0 });
  const mount = (host: HTMLElement) => motion(rich(host, commits, display.clock), device,
    w => w.use(follow("job"), kick("job", pushes)));
  const world = mount(root), peer = mount(other);
  const remove = world.use(surface);
  peer.use(surface);
  display.turn(0);
  const saved = world.checkpoint();
  function refuse(target: World<"job">, why: string) {
    const before = frame(target), pending = display.pending();
    refuses(() => target.restore(saved), why);
    check(frame(target) === before && display.pending() === pending, "Refused restore disturbed the display");
  }

  friction.set(0.7);
  pushes.emit(impulse(0.001, 0));
  display.turn(0);
  refuse(world, "Restored over a different live reading");
  friction.set(0.2);
  pushes.emit(impulse(0.001, 0));
  display.turn(0);
  near(momentum(frame(world)), 0.002, "Refused restore lost a kick", 1e-8);
  refuse(peer, "A peer accepted a foreign checkpoint");
  world.restore(saved);
  display.turn(0);
  near(momentum(frame(world)), 0, "Returning to the saved reading failed to restore motion");
  near(momentum(frame(peer)), 0.002, "Restoring one world rewound its peer", 1e-8);

  // [LAW:behavior-not-structure] Reusing the very same rule gives its new owner a distinct lifetime.
  remove();
  world.use(surface);
  display.turn(0);
  refuse(world, "Restored through a replacement installation");
  saved.dispose();
  world.dispose();
  peer.dispose();
  root.remove();
  other.remove();
}

function forkInputs(device: Device) {
  const root = panel(), display = handClock(0), commits = signal(job("Upload", 1));
  const pushes = events<Impulse>(), rate = signal(0.2);
  const calls: string[] = [];
  const speed = {
    get() { calls.push("read"); return rate.get(); },
    subscribe(refresh: Stop) { calls.push("subscribe"); return rate.subscribe(refresh); },
  };
  const world = motion(rich(root, commits, display.clock), device, w => w.select(speed, () => {
    calls.push("select");
    return [kick("job", pushes)];
  }));
  const pin = api.hold("job", { speed }), drive = world.use(pin);
  display.turn(0);
  commits.set(job("Upload", 2, 12, 160));
  display.turn(0);
  const saved = world.checkpoint();

  // [LAW:behavior-not-structure] Run the launch independently in display
  // turns short enough to cover the entire flight without a stall.
  const release = api.replace(drive, api.free("job"));
  const supply = api.transfer("job", { add: { from: "stock", mass: 0.001 } });
  const hit = api.strike("job", point(0.5, 0.25), impulse(0.0003, 0));
  display.turn(50);
  world.commit(release, supply, hit);
  rate.set(0.4);
  display.turn(100);
  const { exchanges } = frame(world);
  display.turn(100);
  const live = frame(world);
  check(exchanges[0]?.incoming?.source === "stock" && Math.abs(live.pieces[0]!.spin) > 0.01,
    "The independent launch missed the supply or strike");
  const off = world.presentation.subscribe(() => calls.push("paint"));
  calls.length = 0;

  const held = saved.fork(), flight = saved.fork();
  held.commit(api.replace(drive, pin));
  refuses(() => held.commit(api.replace(drive, api.hold("job", { speed: { ...speed } }))),
    "A fork sampled a new reading");
  const overdraw = api.transfer("job", { remove: { to: "bin", mass: 1 } });
  refuses(() => held.commit(release, supply, hit, overdraw), "A fork removed more than the available mass");
  const start = held.advance(0.05);
  near(start.pieces[0]!.velocity[0], 0.2, "Fork lost the saved pin speed");
  check(JSON.stringify(start) === JSON.stringify(flight.advance(0.05)), "Refused edit changed the next sample");
  flight.commit(release, supply, hit);
  const pinned = held.advance(0.2);
  near(pinned.pieces[0]!.centre[0], start.pieces[0]!.centre[0] + 0.04, "Launch disturbed the moving pin");
  held.dispose();
  refuses(() => held.advance(0), "Advanced a disposed fork");
  check(!calls.length && frame(world) === live, "Fork reached the application " + calls);
  off();
  pushes.emit(impulse(0.001, 0));
  display.turn(0);
  near(momentum(frame(world)), momentum(live) + 0.001, "Fork disturbed the live kick", 1e-8);
  world.dispose();
  root.remove();

  const late = saved.fork();
  saved.dispose();
  refuses(() => saved.fork(), "Opened a discarded checkpoint");
  check(JSON.stringify(late.advance(0.25)) === JSON.stringify(pinned), "A branch changed the saved trajectory");
  late.dispose();
  const launched = flight.advance(0.2);
  near(launched.simulatedSeconds, 0.25, "Fork capped deliberate advancement");
  near(launched.omittedSeconds, 0, "Fork omitted requested time");
  check(JSON.stringify(launched.pieces) === JSON.stringify(live.pieces) &&
    JSON.stringify(launched.exchanges) === JSON.stringify(exchanges),
    "Fork diverged from the independent launch or received the live kick");
  flight.dispose();
  check(!calls.length, "A fork reached the disposed application " + calls);
}

function retainedMaterial(device: Device) {
  const root = panel(),
    display = handClock(0),
    commits = signal(job("Upload", 1));
  let release: Stop = () => {};
  const world = motion(rich(root, commits, display.clock), device, (w) => {
    release = w.use(material("job", { density: 2, cuts: [0.5] }));
    w.use(follow("job"));
  });
  display.turn(0);
  world.impulse("job", point(0.25, 0.5), impulse(0.001, 0));
  display.turn(25);
  release();
  let error: unknown;
  try {
    world.use(material("job", { density: 1, cuts: [] }));
  } catch (cause) {
    error = cause;
  }
  check(error instanceof api.MotionError, "Live material was redefined");
  const before = frame(world);
  near(before.pieces[0]!.mass, 2 * 0.036 * 0.024, "Resolved the wrong initial density", 1e-8);
  commits.set(job("Upload now", 2));
  display.turn(0);
  const after = frame(world);
  check(after.pieces.length === 2, "Removing an admission rule erased a cut");
  check(after.pieces[0]!.size[0] > before.pieces[0]!.size[0], "The longer label never grew");
  after.pieces.forEach((p, i) => near(p.mass, before.pieces[i]!.mass, "A resize added or lost material", 1e-8));
  check(after.exchanges.length === 2 && after.exchanges.every(e => !e.incoming && !e.outgoing),
    "Expected a reshape without material transfer for each cut portion");
  near(momentum(after), momentum(before), "Resizing a detached material changed momentum", 1e-8);
  world.dispose();
  root.remove();
}

function materialHistory(device: Device) {
  const root = panel(), detail = panel(), display = handClock(0);
  const world = motion(rich(root, signal(job("Upload", 1)), display.clock), device, w => w.use(api.free("job")));
  const camera = world.view(detail, 1);
  function turn(ms = 0) {
    display.turn(ms);
    return frame(world);
  }
  const initial = turn().pieces[0]!.mass;
  const history = world.record({ seconds: 3 });
  const supply = world.commit(api.transfer("job", { add: { from: "stock", mass: 0.001, velocity: [1, 0] } }));
  // [LAW:behavior-not-structure] A checkpoint between the edit and the
  // paint owes its observer one exchange, even after another camera zooms.
  const pending = world.checkpoint();
  function supplied(image: Frame<"job">) {
    const [exchange] = image.exchanges;
    check(image.exchanges.length === 1 && exchange?.incoming?.source === "stock" && exchange.heat > 0,
      "Missing supply or mixing loss");
    near(exchange.incoming.mass, 0.001, "Wrong amount from stock", 1e-8);
    near(image.pieces[0]!.mass, initial + 0.001, "Lost the added material", 1e-8);
    near(momentum(image), 0.001, "Lost the incoming momentum", 1e-8);
  }
  const loaded = turn();
  supplied(loaded);
  camera.zoom(2);
  check(frame(camera).sample === loaded.sample && frame(world) === loaded, "Zoom advanced the transfer");
  supplied(frame(camera));
  const next = turn(10);
  check(next.exchanges.length === 0, "The next frame repeated the supply");
  near(next.pieces[0]!.mass, initial + 0.001, "Zoom changed the supplied mass", 1e-8);

  world.commit(api.transfer("job", { remove: { to: "bin", mass: 0.0005 } }));
  const reduced = turn();
  check(reduced.exchanges[0]?.outgoing?.destination === "bin", "Lost the destination");
  near(reduced.pieces[0]!.mass, initial + 0.0005, "Removed the wrong amount", 1e-8);
  history.undo(supply);
  const omitted = turn();
  near(omitted.pieces[0]!.mass, initial - 0.0005, "Undo lost the later withdrawal", 1e-8);
  near(momentum(omitted), 0, "Undo retained the supply's momentum", 1e-8);
  history.redo(supply);
  const replayed = turn();
  near(replayed.pieces[0]!.mass, reduced.pieces[0]!.mass, "Redo changed the balance", 1e-8);
  near(momentum(replayed), momentum(reduced), "Redo changed the remaining momentum", 1e-8);
  world.restore(pending);
  supplied(turn());
  pending.dispose();

  const replacement = world.commit(api.transfer("job", {
    remove: { mass: "all", to: "bin" }, add: { mass: 0.002, from: "stock" },
  }));
  const hit = world.commit(api.strike("job", point(0.5, 0.5), impulse(0.0002, 0)));
  const struck = turn();
  near(struck.pieces[0]!.mass, 0.002, "Replacement retained old material", 1e-8);
  near(momentum(struck), 0.0002, "Strike missed the replacement", 1e-8);
  try {
    history.undo(replacement);
    throw Error("Undo redirected the strike to the original material");
  } catch (error) {
    if (!(error instanceof api.HistoryConflict)) throw error;
    check(error.dependent === hit && error.target === "job" && frame(world) === struck,
      "Undo lost the dependent strike or changed the frame");
  }
  history.dispose();
  camera.dispose();
  world.dispose();
  detail.remove();
  root.remove();
}

function intervals(device: Device, reports: Report[]) {
  function flight(frames: number[]) {
    const root = panel(),
      display = handClock(0);
    const commits = signal(job("Upload", 1));
    const pushes = events<Impulse>();
    const world = motion(rich(root, commits, display.clock), device, (w) =>
      w.use(follow("job"), kick("job", pushes)),
    );
    function turn(ms: number) {
      display.turn(ms);
      return frame(world);
    }
    turn(0);
    pushes.emit(impulse(0.00075, 0));
    turn(7);
    commits.set(job("Upload job", 2));
    for (const ms of frames) turn(ms);
    const image = frame(world);
    world.dispose();
    root.remove();
    return image;
  }
  const a = flight([50]),
    b = flight([12, 16, 22]);
  check(JSON.stringify(a.pieces) === JSON.stringify(b.pieces), "Paint intervals changed the path");
  near(a.simulatedSeconds, b.simulatedSeconds, "Paint intervals changed solver time");

  const root = panel(),
    display = handClock(0);
  const inputs = events<Impulse>(),
    waiting = signal<RichCommit<"job">>({ state: "pending" });
  const world = motion(rich(root, waiting, display.clock), device, (w) =>
    w.use(follow("job"), kick("job", inputs)),
  );
  inputs.emit(impulse(0.01, 0));
  check(
    reports.some((r) => r.kind === "skipped" && r.source === inputs && r.revision === null),
    "Waiting event disappeared without a trace",
  );
  waiting.set(job("Audit", 1));
  function turn(ms: number) {
    display.turn(ms);
    return frame(world);
  }
  turn(0);
  world.batch(() => {
    inputs.emit(impulse(0.0003, 0));
    world.batch(() => inputs.emit(impulse(0.0003, 0)));
  });
  const half = 1000 / 240;
  const first = turn(half);
  near(momentum(first), 0.0006, "Waiting event replayed", 1e-8);
  const resume = world.suspend(),
    again = world.suspend();
  turn(300);
  inputs.emit(impulse(0.002, 0));
  resume();
  resume();
  turn(200);
  check(frame(world) === first && !display.pending(), "Suspension still paints");
  check(
    reports.some((r) => r.kind === "skipped" && r.source === inputs && r.revision === 1),
    "Suspended input vanished",
  );
  again();
  check(display.pending() === 1, "Resumption needs one wake");
  const resumed = turn(0);
  near(resumed.omittedSeconds, 0.5, "Suspension charged the wrong gap");
  check(JSON.stringify(first.pieces) === JSON.stringify(resumed.pieces), "Suspended physics advanced");
  const stalled = turn(1000);
  near(stalled.omittedSeconds, 1.4, "Stall omitted the wrong time");
  near(stalled.simulatedSeconds, 0.1, "Stall exceeded its catch-up budget");
  near(turn(half).simulatedSeconds, 13 / 120, "Stall or pause dropped a half tick");
  world.dispose();
  root.remove();
}

export function behaviors(device: Device, reports: Report[]) {
  broadcasts(device);
  release(device, reports);
  intervals(device, reports);
  sharedDate(device);
  handoff(device);
  replaceInputs(device, reports);
  recordedInputs(device);
  checkpointInputs(device);
  forkInputs(device);
  retainedMaterial(device);
  materialHistory(device);
}
