import { centre, click, handClock, key, mouse, nextFrame, send, type Point } from "./runner";
import type { DisplayClock, Edit, Observation, Operation, Piece } from "../../packages/motion/src/index";
import { drawingValidity } from "../../src/render/frame-validity";
import type { Clock, Device, Elements, Impulse, View, World, RichCommit, Setup } from "../../packages/motion/src/index";
import type { RenderOptions } from "@promptctl/rich-js";

interface Job {
  id: string;
  label: string;
  run(): void;
}
declare const caller: Pick<
  typeof import("@promptctl/rich-js"),
  "RichText" | "FlexStrip" | "ColorDepth" | "SEPARATOR_STYLES" | "DEFAULT_TERMINAL_THEME"
> & {
  api: typeof import("../../packages/motion/src/index");
  observe: typeof import("../../packages/motion/src/mobx").observe;
  observable: typeof import("mobx").observable;
  runInAction: typeof import("mobx").runInAction;
  pinJob(world: World<string>): readonly [Operation<string>, Operation<string>];
  movingStop(w: Setup<"job" | "stop">): {
    speed: { set(value: number): void };
    started: { emit(value: Impulse): void };
    finished: { emit(value: Impulse): void };
    locked: { set(value: boolean): void };
  };
  panel(
    root: HTMLElement,
    device: Device,
    clock: Clock,
  ): {
    world: World<string>;
    layout: Elements<string>;
    render(jobs: Job[]): void;
    dispose(): void;
  };
};
const { api, FlexStrip, RichText, ColorDepth, SEPARATOR_STYLES } = caller;
const { motion, follow, signal, rich, displayClock, displayWake, point, impulse } = api;
function check(ok: unknown, message: string): asserts ok {
  if (!ok) throw Error(message);
}

export function frame<K>(view: View<K>) {
  const shown = view.presentation.get();
  if (shown.state === "failed" || shown.state === "stale") throw shown.error;
  if (shown.state !== "current") throw Error("Expected a current layout, found " + shown.state);
  return shown.frame;
}

function part(view: View<string>, key: string) {
  const piece = frame(view).pieces.find((p) => p.key === key);
  if (!piece) throw Error("Missing material for " + key);
  return piece;
}

function host(width = 600, height = 120) {
  const root = document.body.appendChild(document.createElement("div"));
  root.style.cssText = "position:relative;width:" + width + "px;height:" + height + "px";
  return root;
}

function local(root: HTMLElement, x: number, y: number) {
  const rect = root.getBoundingClientRect();
  return {
    x: rect.left + (x * rect.width) / root.clientWidth,
    y: rect.top + (y * rect.height) / root.clientHeight,
  };
}

// [LAW:no-ambient-temporal-coupling] Chrome owns capture and click delivery.
// Each input gives the fitted world 12 ms before the next one.
export async function hold(clock: ReturnType<typeof handClock>, at: Point) {
  let point = at;
  await mouse({ type: "mousePressed", ...at, button: "left", buttons: 1, clickCount: 1 });
  clock.turn(12);
  return {
    async move(dx: number, dy: number) {
      point = { x: at.x + dx, y: at.y + dy };
      await mouse({ type: "mouseMoved", ...point, button: "left", buttons: 1 });
      clock.turn(12);
    },
    release: () => mouse({ type: "mouseReleased", ...point, button: "left", buttons: 0, clickCount: 1 }),
  };
}

export function settle(clock: ReturnType<typeof handClock>, what: string) {
  for (let i = 0; i < 25 && clock.pending(); i++) clock.turn(60);
  check(!clock.pending(), what + " kept requesting frames");
}

function pixel(root: HTMLElement, x: number, y: number) {
  const canvas = root.querySelector("canvas")!;
  return canvas
    .getContext("2d")!
    .getImageData(
      Math.floor((x * canvas.width) / root.clientWidth),
      Math.floor((y * canvas.height) / root.clientHeight),
      1,
      1,
    ).data;
}

function row(device: Device, root: HTMLElement) {
  const clock = handClock(0);
  const commits = signal<RichCommit<string>>({ state: "pending" });
  const world = motion(rich(root, commits, clock.clock), device, (w) =>
    w.use(follow("build"), follow("tests"), follow("deploy")),
  );
  let revision = 0;
  function draw(
    jobs: Job[],
    separator?: typeof SEPARATOR_STYLES.powerline,
    positions?: string[],
    selection = "release",
    maxWidth = 60,
  ) {
    const fit = FlexStrip.fit(
      jobs.map(({ id, label }, i) => ({
        key: id,
        content: new RichText(label, { end: "", style: "#ffffff on " + (i === 0 ? "#c62333" : "#1546c6") }),
      })),
      { maxWidth, separator, colorSystem: ColorDepth.TRUECOLOR },
    );
    commits.set({
      state: "ready",
      revision: ++revision,
      fit,
      selection,
      terminal: caller.DEFAULT_TERMINAL_THEME,
      geometry: { originPx: [0, 0], cellPx: [10, 24] },
      action: (id, r, col) => {
        const job = jobs.find((j) => j.id === id)!;
        return {
          generation: 1,
          activate() {
            positions?.push([id, r, col].join("/"));
            job.run();
          },
        };
      },
    });
    clock.turn(0);
    return fit;
  }
  return { world, clock, draw };
}

function job(id: string, label: string, actions: string[] = []): Job {
  return {
    id,
    label,
    run() {
      actions.push(label);
    },
  };
}

async function joined(device: Device) {
  const root = host(),
    other = host(840, 112);
  const { world, clock, draw } = row(device, root);
  const actions: string[] = [];
  const list = [job("build", " AA "), job("deploy", "  B  ")];
  const capOnly = [job("build", ""), job("deploy", "  B  ")];
  const measured = draw(capOnly, SEPARATOR_STYLES.powerline, actions, "caps");
  check(
    measured.spansByKey.get("build")?.length === 0 &&
      Math.abs(part(world, "build").mass - (10 * 24) / 1e6) < 1e-8 &&
      pixel(root, 13, 12)[0]! > 150,
    "An empty label lost a visible Powerline cap",
  );
  await click(local(root, 13, 12));
  check(!actions.length, "A cap without a label claimed input");
  draw(list, SEPARATOR_STYLES.powerline, actions);
  // Nine cells of body ink, one shared arrow and two half caps.
  const area = frame(world).pieces.reduce((s, p) => s + p.mass, 0);
  check(Math.abs(area - (11 * 10 * 24) / 1e6) < 1e-8, "Double-counted a shared join: " + area);
  check(
    pixel(root, 51, 12)[0]! > 150 && pixel(root, 58, 2)[2]! > 150 && pixel(root, 1, 12)[3] === 0,
    "A shared arrow or its leading notch was lost",
  );
  await click(local(root, 52, 12));
  await click(local(root, 58, 2));
  await click(local(root, 65, 12));
  check(actions.join() === "deploy/0/6", "A join claimed an action or shifted its neighbor");
  const initial = frame(world);
  const detail = world.view(other, 1.5);
  check(
    !clock.pending() && frame(detail).sample === initial.sample && frame(detail).pieces === initial.pieces,
    "An additional camera advanced the simulation",
  );
  detail.zoom(2);
  check(
    frame(detail).sample === initial.sample && pixel(other, 102, 24)[0]! > 150,
    "Camera zoom moved the world or missed the tip",
  );
  await click(local(other, 130, 24));
  check(actions.length === 2, "A scaled camera picked the wrong anchor");
  world.impulse("deploy", point(0.6, 0.38), impulse(0.001, 0));
  check(clock.pending() === 1, "A second camera owns an extra tick");
  clock.turn(35);
  check(
    frame(world).pieces === frame(detail).pieces && pixel(root, 64, 10)[3] === 0,
    "A camera stepped the solver or a gap stayed filled",
  );
  other.style.width = "0";
  clock.turn(18);
  check(
    detail.presentation.get().state === "stale" && frame(world).sample > initial.sample,
    "A failed camera broke its peer",
  );
  root.style.width = "0";
  clock.turn(16);
  check(!clock.pending() && world.presentation.get().state === "stale", "Unavailable views kept drawing");
  other.style.width = "840px";
  detail.retry();
  const recovered = frame(detail);
  check(clock.pending() === 1, "Restoring just the camera left the simulation paused");
  clock.turn(16);
  check(frame(detail).sample > recovered.sample, "Camera stayed on an old sample");
  root.style.width = "600px";
  world.retry();
  const again = world.presentation.subscribe(() => {
    if (world.presentation.get().state !== "current") return;
    again();
    world.impulse("deploy", point(0.6, 0.38), impulse(0.001, 0));
  });
  clock.turn(16);
  check(frame(detail).pieces === frame(world).pieces, "Recovered camera is behind");
  detail.dispose();
  check(
    !other.querySelector("canvas") && clock.pending() === 1,
    "View close stopped the world or leaked its canvas",
  );
  clock.turn(25);
  await click(local(root, 20, 14));
  check(actions.at(-1) === "build/0/2", "Peer stopped receiving presses");
  draw(list, SEPARATOR_STYLES.plain, actions, "plain");
  check(
    Math.abs(frame(world).pieces.reduce((s, p) => s + p.mass, 0) - (12 * 10 * 24) / 1e6) < 1e-8,
    "Plain seam was counted twice",
  );
  await click(local(root, 55, 12));
  check(actions.at(-1) === "build/0/2", "Plain divider took a click");
  const ragged = [job("build", " ABCDE\n X"), job("deploy", "  B  ")];
  draw(ragged, undefined, actions, "two lines");
  check(
    Math.abs(part(world, "build").mass - (8 * 10 * 24) / 1e6) < 1e-8 && pixel(root, 65, 10)[3] === 0,
    "Ragged label filled a hole",
  );
  await click(local(root, 15, 35));
  await click(local(root, 35, 35));
  check(actions.slice(-2).join() === "build/1/1,deploy/1/3", "Lost the second row's final anchors " + actions);
  let duplicate = "";
  try {
    draw([list[0]!, list[0]!]);
  } catch (e) {
    duplicate = String(e);
  }
  check(
    duplicate.includes("Duplicate FlexStrip key") && frame(world).pieces.length === 2,
    "Duplicate keys did not fail before admission",
  );
  world.dispose();
  other.remove();
  root.remove();
}

async function membership(device: Device) {
  const root = host();
  const { world, clock, draw } = row(device, root);
  const actions: string[] = [];
  const jobs = [job("build", " Build ", actions)];
  world.use(api.grab("build"));
  draw(jobs, undefined, undefined, "release", 0);
  const first = frame(world);
  check(
    first.members.length === 1 &&
      first.members[0]?.status === "clipped" &&
      first.members[0].key === "build" &&
      first.pieces.length === 0,
    "Clipping lost membership or invented mass",
  );
  draw(jobs);
  const grip = local(root, 23, 12);
  await mouse({ type: "mousePressed", ...grip, button: "left", buttons: 1 });
  draw([]);
  draw(jobs);
  await mouse({ type: "mouseReleased", ...grip, button: "left", buttons: 0 });
  check(actions.length === 0, "An identical reentry inherited an old press");
  await click(grip);
  check(actions.join() === " Build ", "New press could not reach the reclaimed material");
  const held = await hold(clock, grip);
  await held.move(0, 12);
  check(part(world, "build").velocity[1] > 0, "The strip did not pick up Build");
  draw([]);
  clock.turn(190);
  draw(jobs);
  await held.move(0, -8);
  await held.release();
  check(
    actions.join() === " Build " && !clock.pending() && part(world, "build").velocity[1] === 0,
    "The new Build inherited the old drag or its release",
  );
  world.impulse("build", point(0.5, 0.5), impulse(0.001, 0));
  clock.turn(25);
  const moving = part(world, "build");
  const clipped = draw(jobs, undefined, undefined, "release", 0);
  check(
    clipped.spansByKey.get("build")?.length === 0 &&
      part(world, "build").status === "clipped" &&
      !root.hasAttribute("data-motion-presented"),
    "An empty span dropped the control or kept its drawing",
  );
  draw(jobs);
  check(part(world, "build").velocity[0] === moving.velocity[0], "Zero columns lost momentum");
  draw([]);
  clock.turn(50);
  draw(jobs, undefined, undefined, "release", 0);
  clock.turn(160);
  check(part(world, "build").status === "clipped", "An old retirement expired after readmission");
  draw([]);
  check(
    part(world, "build").status === "retiring" && !root.hasAttribute("data-motion-presented"),
    "Removing a clipped control restored paint or kept membership",
  );
  world.dispose();
  root.remove();
}

// [LAW:behavior-not-structure] Keep a real press on the shorter row's end
// across changes in cell size. Only taking the cell away ends capture.
async function rowEdge(device: Device) {
  const root = host(128, 64), clock = handClock(0);
  const commits = signal<RichCommit<"job">>({ state: "pending" });
  const world = motion(rich(root, commits, clock.clock), device, w =>
    w.use(follow("job"), api.grab("job"), api.material("job", { density: 1, cuts: [0.5] })));
  let revision = 0, captured = false;
  root.addEventListener("gotpointercapture", () => { captured = true; });
  root.addEventListener("lostpointercapture", () => { captured = false; });
  function draw(width: number, upper = "XXX") {
    const content = new RichText(upper + "\nYYYY", { end: "", style: "#ffffff on #1546c6" });
    commits.set({
      state: "ready", revision: ++revision, selection: "edge",
      fit: FlexStrip.fit([{ key: "job", content }], { maxWidth: 20, colorSystem: ColorDepth.TRUECOLOR }),
      geometry: { originPx: [0, 0], cellPx: [width, 20] },
      action: () => ({ generation: 1, activate() {} }),
    });
    clock.turn(0);
  }
  draw(14);
  const pull = await hold(clock, local(root, 42, 10));
  await pull.move(0, 20);
  check(captured, "The upper row missed the press on its edge");
  for (const width of [9, 7.8]) {
    draw(width);
    await pull.move(0, 32);
    check(captured, "Rescaling the same row to " + width + " px cells released the drag");
  }
  draw(7.8, "XX");
  await pull.move(0, 40);
  check(!captured, "Removing the held cell kept the drag");
  await pull.release();
  world.dispose();
  root.remove();
}

async function grips(device: Device) {
  const root = host(600, 24),
    detail = host(600, 168),
    panel = host(600, 168);
  panel.className = "release";
  const strip = row(device, root);
  const clock = handClock(0);
  const ui = caller.panel(panel, device, clock.clock);
  const actions: string[] = [];
  const deploy = job("deploy", "Deploy now", actions);
  const build = job("build", "Build", actions);
  const magnification = 2;
  const fits = [
    { name: "RichJS", world: strip.world, clock: strip.clock, root: detail, zoom: magnification, render: strip.draw },
    { name: "React", world: ui.world, clock, root: panel, zoom: 1, render: ui.render },
  ];
  for (const fit of fits) {
    fit.world.use(api.grab("deploy"));
    fit.render([deploy, build]);
    fit.clock.turn(0);
  }
  const camera = strip.world.view(detail, magnification);

  for (const fit of fits) {
    const { name, world, clock, root, zoom, render } = fit;
    const peer = fits.find((other) => other !== fit)!;
    const idle = frame(peer.world);
    const start = part(world, "deploy");
    const targetX = start.centre[0] + part(world, "build").size[0];
    const aim = (x: number, y: number) => local(root, x * 1000 * zoom, y * 1000 * zoom);
    const edge = aim(start.centre[0] + 0.35 * start.size[0], start.centre[1]);

    // Both releases hit the original cell. Only the excursion in CSS pixels differs.
    for (const distance of [2, 4]) {
      const press = await hold(clock, edge);
      await press.move(0, distance);
      await press.move(0, 0);
      await press.release();
      clock.turn(12);
      check(actions.join() === deploy.label, name + " misclassified " + distance + " px of travel " + actions);
    }
    actions.length = 0;
    settle(clock, name + " after the short drag");

    const pull = await hold(clock, edge);
    for (const dy of [8, 16, 24]) await pull.move(0, dy * zoom);
    render([build, deploy]);
    clock.turn(0);
    for (const dy of [32, 40, 48, 56, 64, 72, 80]) await pull.move(0, dy * zoom);
    const lifted = part(world, "deploy");
    await pull.release();
    clock.turn(12);
    const flying = part(world, "deploy");
    check(
      lifted.centre[1] > start.centre[1] && flying.centre[1] > lifted.centre[1] && flying.angle > 0,
      name + " lost the edge throw across reorder " + JSON.stringify({ lifted, flying }),
    );

    // [LAW:behavior-not-structure] Catch the visible control as it returns
    // and make it change direction again.
    clock.turn(60);
    const returning = part(world, "deploy");
    check(returning.velocity[1] < 0, name + " never started returning " + JSON.stringify(returning));
    const caught = await hold(clock, aim(...returning.centre));
    for (const dy of [8, 16, 24, 32, 40]) await caught.move(0, dy * zoom);
    // The panel has committed a new revision, but has not painted it yet.
    // Pointer capture must still release its constraint in that interval.
    render([build, deploy]);
    await caught.release();
    clock.turn(0);
    check(part(world, "deploy").velocity[1] > 0 && !actions.length, name + " missed the catch or clicked");
    peer.clock.turn(12);
    check(frame(peer.world) === idle && !peer.clock.pending(), name + " drag woke " + peer.name);
    settle(clock, name + " after release");
    const back = part(world, "deploy");
    check(
      Math.abs(back.centre[0] - targetX) < 1e-6 && Math.abs(back.centre[1] - start.centre[1]) < 1e-6,
      name + " returned to the wrong layout " + JSON.stringify(back),
    );
    const held = await hold(clock, aim(...back.centre));
    await held.move(0, 12 * zoom);
    const resume = world.suspend();
    await held.release();
    check(!clock.pending() && !actions.length, name + " woke or activated during suspension");
    resume();
    settle(clock, name + " after suspension");
    check(part(world, "deploy").centre[1] === back.centre[1], name + " retained a suspended grip");
  }

  const resting = part(strip.world, "deploy");
  const centrePx = local(detail, resting.centre[0] * 1000 * magnification, resting.centre[1] * 1000 * magnification);
  const hand = await hold(strip.clock, centrePx);
  await hand.move(0, 32);
  const saved = strip.world.checkpoint();
  const loaded = part(strip.world, "deploy");
  // [LAW:behavior-not-structure] The same hand must reproduce the next pull,
  // including the velocity it would have had without reconstruction.
  await hand.move(0, 64);
  const continued = part(strip.world, "deploy");
  await hand.move(0, 48);
  strip.world.restore(saved);
  strip.clock.turn(0);
  check(part(strip.world, "deploy").centre[1] === loaded.centre[1], "Restore lost the loaded spring");
  await hand.move(0, 64);
  const resumed = part(strip.world, "deploy");
  check(resumed.centre[1] > loaded.centre[1] && resumed.centre[1] === continued.centre[1] &&
    resumed.velocity[1] === continued.velocity[1] && frame(camera).pieces === frame(strip.world).pieces,
    "The restored hand changed the next pull or lost a camera");
  await hand.release();
  settle(strip.clock, "restored grip release");
  try {
    strip.world.restore(saved);
    throw Error("Restore reattached a released pointer");
  } catch (error) {
    if (!(error instanceof api.MotionError)) throw error;
  }
  saved.dispose();
  check(!actions.length && !strip.clock.pending() && part(strip.world, "deploy").centre[1] === resting.centre[1],
    "Releasing the restored grip activated Deploy or left it under load");

  // A grip can be holding a load even when the shared sample is idle.
  const pulled = await hold(strip.clock, centrePx);
  await pulled.move(0, 32);
  settle(strip.clock, "loaded camera grip");
  check(part(strip.world, "deploy").centre[1] > resting.centre[1], "Expected a loaded grip");
  detail.style.width = "0";
  camera.retry();
  await pulled.release();
  check(camera.presentation.get().state === "stale" && strip.clock.pending() === 1,
    "Losing a grip in one camera left its healthy peer asleep");
  settle(strip.clock, "release into the surviving view");
  check(part(strip.world, "deploy").centre[1] === resting.centre[1], "The survivor retained the grip");
  ui.dispose();
  strip.world.dispose();
  check(!clock.pending() && !strip.clock.pending(), "Closing the fitted views woke their displays");
  panel.remove();
  detail.remove();
  root.remove();
}

// [LAW:behavior-not-structure] A tilted corner must clear the row too.
function edges({ size: [w, h], centre: [, y], angle }: Piece<string>) {
  const half = (Math.abs(w * Math.sin(angle)) + Math.abs(h * Math.cos(angle))) / 2;
  return { top: y - half, bottom: y + half };
}

async function packedRow(device: Device) {
  const bar = host(), panel = host(600, 168), detail = host(600, 168);
  panel.className = "release";
  const strip = row(device, bar);
  const panelClock = handClock(0);
  const ui = caller.panel(panel, device, panelClock.clock);
  for (const { name, world, clock, root, render } of [
    { name: "RichJS", world: strip.world, clock: strip.clock, root: bar, render: strip.draw },
    { name: "React", world: ui.world, clock: panelClock, root: panel, render: ui.render },
  ]) {
    const actions: string[] = [];
    const a = job("build", "Build", actions);
    const b = job("tests", "Tests", actions);
    const c = job("deploy", "Ship!", actions);
    const jobs = [a, b, c];
    world.use(api.grab(a.id), ...jobs.map(({ id }) => api.solid(id, { friction: 0.3, restitution: 0 })));
    render(jobs);
    clock.turn(0);
    const camera = world.view(detail, 1.5);
    const pose = ({ id }: Job) => part(world, id);
    // Equal-width labels let each host supply its own three slots.
    const slots = jobs.map(pose);
    const at = (slot: Piece<string>) => local(root, slot.centre[0] * 1000, slot.centre[1] * 1000);
    const first = at(slots[0]!), last = at(slots[2]!);
    const dx = last.x - first.x;
    const dy = 2 * slots[0]!.size[1] * 1000;
    const across = Array.from({ length: 16 }, (_, i) => dx * (i + 1) / 16);

    const push = await hold(clock, first);
    const pair = (one: string, two: string) => [one, two].sort().join();
    const impacts = new Set<string>();
    for (const x of across) {
      await push.move(x, 0);
      const { contacts } = frame(world);
      check(contacts === frame(camera).contacts, name + " cameras disagreed about contact");
      for (const { a, b, normalImpulse } of contacts)
        if (normalImpulse > 0) impacts.add(pair(a.key, b.key));
      check(pose(a).centre[0] < pose(b).centre[0] && pose(b).centre[0] < pose(c).centre[0],
        name + " pulled straight through a solid neighbor");
    }
    check(impacts.has(pair(a.id, b.id)) && impacts.has(pair(b.id, c.id)),
      name + " did not transmit the push through the row " + [...impacts]);
    await push.release();
    settle(clock, name + " after the blocked pull");
    camera.dispose();

    const pull = await hold(clock, first);
    const clear = () => edges(pose(a)).top > Math.max(edges(pose(b)).bottom, edges(pose(c)).bottom);
    for (let step = 1; step <= 8 && !clear(); step++) await pull.move(0, dy * step / 8);
    check(clear(), name + " could not lift Build clear of the row");
    const order = [b, c, a];
    render(order);
    clock.turn(0);
    check(clear() && pose(a).centre[0] < pose(b).centre[0], name + " jumped across the row on refit");
    for (const x of across) {
      await pull.move(x, dy);
      check(clear(), name + " crossed without clearance " + JSON.stringify(frame(world).pieces));
    }
    settle(clock, name + " at the opening");
    check(clear() && pose(a).centre[0] > pose(c).centre[0], name + " never passed the last neighbor");
    await pull.move(dx, 0);
    await pull.release();
    settle(clock, name + " after reorder");
    check(!actions.length, name + " activated a job during a drag");
    for (const [i, job] of order.entries()) {
      const point = at(pose(job)), slot = at(slots[i]!);
      check(Math.hypot(point.x - slot.x, point.y - slot.y) < 0.5,
        name + " missed the new slot for " + job.id + " " + JSON.stringify(pose(job)));
    }
    await click(last);
    check(actions.join() === a.label, name + " lost the reordered action " + actions);
    settle(clock, name + " after activation");
    moveStop(name, world, clock, render);
  }
  ui.dispose();
  strip.world.dispose();
  detail.remove();
  panel.remove();
  bar.remove();
}

function moveStop(name: string, world: World<string>, clock: ReturnType<typeof handClock>, render: (jobs: Job[]) => void) {
  const { speed, started, finished, locked } = caller.movingStop(world);
  const stop = job("stop", "Pause"), work = job("job", "Build");
  const x = () => part(world, "stop").centre[0];
  render([stop, work]);
  clock.turn(0);
  const start = x(), target = part(world, "job").centre[0];
  render([work, stop]);
  clock.turn(50);
  check(Math.abs(x() - start - 0.01) < 1e-6, name + " missed the initial 0.2 m/s");
  speed.set(0.4);
  // [LAW:behavior-not-structure] Vertical momentum isolates both kicks from the horizontal refit.
  started.emit(impulse(0, 0.0002));
  finished.emit(impulse(0, 0.0002));
  clock.turn(0);
  const kicked = part(world, "job");
  check(Math.abs(kicked.velocity[1] * kicked.mass - 0.0004) < 1e-8, name + " lost a kick during the speed change");
  clock.turn(50);
  check(Math.abs(x() - start - 0.03) < 1e-6, name + " did not double the speed in flight");
  // [LAW:no-ambient-temporal-coupling] The lock's selector was registered
  // first. It must take the job from the spring in one change, in either direction.
  locked.set(true);
  clock.turn(0);
  const held = part(world, "job").centre;
  check(Math.abs(held[0] - start) > 0.001, name + " missed the job in flight");
  clock.turn(50);
  const pinned = part(world, "job").centre;
  check(Math.hypot(pinned[0] - held[0], pinned[1] - held[1]) < 1e-6, name + " failed to pin the job");
  locked.set(false);
  settle(clock, name + " after the speed change");
  check(Math.abs(part(world, "job").centre[0] - start) < 1e-6, name + " lost the job's layout target on unlock");
  check(Math.abs(x() - target) < 1e-6, name + " changed the destination with the speed");
}

async function failedGripEdit(device: Device) {
  async function pull(attempt: boolean) {
    const root = host();
    const { world, clock, draw } = row(device, root);
    const push = api.events<Impulse>();
    const recipient = world.use(api.kick("tests", push));
    world.use(api.grab("build"));
    draw([job("build", "Build"), job("tests", "Tests")]);
    const hand = await hold(clock, local(root, 25, 12));
    await hand.move(0, 16);
    world.commit(api.transfer("build", { add: { from: "stock", mass: 0.001 } }));

    // [LAW:no-ambient-temporal-coupling] A refused edit must not split a
    // delayed frame into two shorter intervals with separate catch-up budgets.
    clock.elapse(61);
    if (attempt) {
      const before = world.presentation.get();
      let published = 0;
      const stop = world.presentation.subscribe(() => published++);
      try {
        // Only the replacement is too light for the final withdrawal.
        world.commit(
          api.replace(recipient, api.kick("build", push)),
          api.transfer("build", { remove: { to: "bin", mass: "all" }, add: { from: "roll", mass: 0.0005 } }),
          api.transfer("build", { remove: { to: "bin", mass: 0.001 } }),
        );
        throw Error("Withdrew more than the replacement weighed");
      } catch (error) {
        if (!(error instanceof api.MotionError) || !error.message.includes("Removal")) throw error;
      }
      stop();
      check(!published && world.presentation.get() === before && clock.pending() === 1,
        "A failed replacement published or displaced the pending frame");
    }
    clock.turn(60);
    const { pieces, exchanges, simulatedSeconds, omittedSeconds } = frame(world);
    check(exchanges.length === 1 && exchanges[0]?.incoming?.source === "stock" && omittedSeconds > 0,
      "The delayed frame lost its supply or its time limit");
    const loaded = part(world, "build");
    push.emit(impulse(0.001, 0));
    await hand.move(0, 64);
    const pulled = frame(world).pieces;
    check(part(world, "build").centre[1] > loaded.centre[1] && part(world, "tests").velocity[0] > 0,
      "The next pull or the original kick recipient was lost");
    await hand.release();
    clock.turn(12);
    const released = frame(world).pieces;
    world.dispose();
    root.remove();
    return JSON.stringify({ pieces, exchanges, simulatedSeconds, omittedSeconds, pulled, released });
  }
  // [LAW:behavior-not-structure] Only one hand encounters the failed edit.
  const control = await pull(false);
  check(await pull(true) === control, "The failed replacement changed the next frame, pull or release");
}

async function undoDrag(device: Device) {
  const root = host();
  const { world, clock, draw } = row(device, root);
  const actions: string[] = [];
  const editing = api.signal(true);
  world.select(editing, enabled => enabled ? [api.grab("build")] : []);
  draw([job("build", "Build", actions), job("tests", "Tests", actions)]);
  const gestures: { edit: Edit; key: string }[] = [];
  const history = world.record({
    seconds: 30,
    onGesture(edit, key) {
      if (!editing.get()) world.use(api.grab("build"));
      gestures.push({ edit, key });
    },
  });

  const build = () => part(world, "build");
  const mass = () => part(world, "tests").mass;
  const start = build(), initial = mass();
  const hand = await hold(clock, local(root, 25, 12));
  await hand.move(0, 12);
  const supply = world.commit(api.transfer("tests", { add: { from: "stock", mass: 0.001 } }));
  await hand.move(0, 24);
  await hand.move(0, 36);
  const lifted = build();
  check(!gestures.length, "A pull reached the app's Undo stack before release");
  await hand.release();
  const [drag] = gestures;
  check(drag?.key === "build", "Releasing Build did not identify its drag");

  // [LAW:behavior-not-structure] Undo must invalidate a press even
  // when the same control stays under the pointer.
  const stale = await hold(clock, local(root, 75, 12));
  const coast = build(), supplied = mass();
  check(lifted.centre[1] > start.centre[1] && coast.centre[1] > lifted.centre[1] && supplied > initial,
    "Expected Build in flight beside the heavier Tests");
  history.undo(drag.edit);
  clock.turn(0);
  await stale.release();
  check(!actions.length, "The drag or the obsolete press activated a control");
  check(JSON.stringify(build()) === JSON.stringify(start) && mass() === supplied,
    "Undo left part of the drag or removed the intervening supply");
  history.redo(drag.edit);
  clock.turn(0);
  check(JSON.stringify(build()) === JSON.stringify(coast) && mass() === supplied,
    "Redo changed the throw or repeated the supply");
  history.undo(supply);
  clock.turn(0);
  check(JSON.stringify(build()) === JSON.stringify(coast) && mass() === initial,
    "Undoing the supply interrupted the recorded drag");
  await click(local(root, coast.centre[0] * 1000, coast.centre[1] * 1000));
  check(gestures.length === 1 && actions.join() === "Build", "Expected one drag and one fresh click");
  const second = await hold(clock, local(root, coast.centre[0] * 1000, coast.centre[1] * 1000));
  await second.move(10, 0);
  editing.set(false);
  await second.release();
  check(gestures[1]?.key === "build" && gestures.at(-1) === gestures[1],
    "Withdrawing a loaded grip did not hand off a single edit under the new rules");
  history.undo(gestures[1].edit);
  clock.turn(0);
  check(!editing.get(), "Undoing an interrupted drag rewound its selector");
  history.dispose();
  world.dispose();
  root.remove();
}

function undoCollision(device: Device) {
  const updates = api.events<Impulse>();
  let deliveries = 0;
  const unsubscribe = updates.listen(() => deliveries++);
  const build = job("job", "Build"), tests = job("tests", "Tests"), stop = job("stop", "Pause");
  const compact = [build, tests, stop], expanded = [build, tests, job("review", "Review"), stop];
  function mount() {
    const root = host();
    const { world, clock, draw } = row(device, root);
    const release = caller.pinJob(world);
    const drive = world.use(api.hold("stop", { speed: 0.2 }));
    world.use(api.kick("tests", updates), api.solid("stop", { friction: 0, restitution: 0.3 }));
    draw(compact);
    draw(expanded);
    return { root, world, clock, draw, drive, release };
  }

  // [LAW:behavior-not-structure] The second fit never receives the launch.
  // Both receive the same returning stop and push perpendicular to the impact.
  const recorded = mount(), control = mount(), detail = host();
  const { world, clock, release } = recorded;
  const camera = world.view(detail, 1.5);
  function advance(ms: number) {
    clock.turn(ms);
    control.clock.turn(ms);
  }
  function state({ members, pieces, contacts, exchanges, simulatedSeconds, omittedSeconds }: Observation<string>) {
    return JSON.stringify({ members, pieces, contacts, exchanges, simulatedSeconds, omittedSeconds });
  }
  advance(41);
  const history = world.record({ seconds: 30 });
  const at = point(0.5, 0.5), push = impulse(0.001, 0);
  try {
    world.commit(...release, api.strike("stop", at, push));
    throw Error("The pinned stop accepted a strike");
  } catch (error) {
    if (!(error instanceof api.MotionError)) throw error;
  }
  advance(10);
  check(state(frame(world)) === state(frame(control.world)), "The failed launch changed the next step");
  check(part(world, "stop").velocity[0] > 0, "Expected a moving stop at launch");
  const checkpoint = world.checkpoint();
  const before = state(frame(world));
  const launch = world.commit(...release);
  advance(18);
  const struck = part(world, "tests");
  check(
    frame(world).contacts.some(({ a, b, normalImpulse }) =>
      normalImpulse > 0 && [a.key, b.key].sort().join() === "job,tests") &&
      struck.velocity[0] > 0,
    "Build never transferred momentum to Tests",
  );
  for (const { world, draw, drive } of [recorded, control]) {
    draw(compact);
    world.commit(api.replace(drive, api.hold("stop", { speed: 0.3 })));
  }
  updates.emit(impulse(0, 0.0002));
  advance(0);
  const launched = state(frame(world)), original = world.checkpoint();
  history.undo(launch);
  clock.turn(0);
  const undone = part(world, "tests");
  check(undone.velocity[0] < struck.velocity[0] && undone.velocity[1] > 0 &&
    part(world, "stop").velocity[0] < -0.29 && state(frame(world)) === state(frame(control.world)),
    "Undo must remove the impact and keep the returning stop and independent push");
  check(frame(camera).pieces === frame(world).pieces, "The second camera kept the impact");
  const fork = original.fork();
  check(state(fork.advance(0)) === launched, "Undo changed the saved outcome");
  advance(7);
  const independent = state(frame(control.world));
  check(state(frame(world)) === independent, "The unlaunched fits diverged on the next step");
  fork.advance(0.007);
  history.redo(launch);
  clock.turn(50);
  check(frame(world).contacts.some(({ a, b, normalImpulse }) =>
    normalImpulse > 0 && [a.key, b.key].sort().join() === "stop,tests") &&
    state(frame(world)) === state(fork.advance(0.05)),
    "Redo did not reproduce the collision with the returning stop");
  fork.dispose();
  original.dispose();
  recorded.draw(expanded);
  world.restore(checkpoint);
  clock.turn(0);
  check(state(frame(world)) === before && frame(camera).pieces === frame(world).pieces,
    "Restore missed the moving stop or left a stale camera");
  control.clock.turn(0);
  check(deliveries === 1 && state(frame(control.world)) === independent,
    "Reconstruction repeated the shared input or changed the independent fit");
  const discard = checkpoint.dispose;
  discard();
  try {
    world.restore(checkpoint);
    throw Error("Restored a discarded checkpoint");
  } catch (error) {
    if (!(error instanceof api.MotionError) || !error.message.includes("disposed")) throw error;
  }
  history.dispose();
  unsubscribe();
  camera.dispose();
  detail.remove();
  for (const { root, world } of [recorded, control]) {
    world.dispose();
    root.remove();
  }
}

async function checkpointCollision(device: Device) {
  const root = host(), detail = host();
  const { world, clock, draw } = row(device, root);
  const release = caller.pinJob(world);
  const actions: string[] = [];
  const build = job("job", "Build"), tests = job("tests", "Tests");
  draw([job("deploy", "Start", actions), build, tests]);
  const camera = world.view(detail, 1);
  world.commit(...release);
  clock.elapse(18);
  world.commit(api.transfer("tests", { add: { from: "stock", mass: 0.001 } }));

  // [LAW:no-ambient-temporal-coupling] The impact and supply await one
  // paint. Saving halfway through its delay must leave one catch-up budget.
  clock.elapse(60);
  const saved = world.checkpoint();
  function observe(ms: number) {
    clock.turn(ms);
    const { members, pieces, contacts, exchanges, simulatedSeconds, omittedSeconds } = frame(world);
    check(frame(camera).pieces === pieces && frame(camera).contacts === contacts,
      "The second camera missed the restored sample");
    return { members, pieces, contacts, exchanges, simulatedSeconds, omittedSeconds, pending: clock.pending() };
  }
  function continueMotion() {
    const impact = observe(60);
    const [supply] = impact.exchanges;
    check(impact.exchanges.length === 1 && supply?.incoming?.source === "stock" && impact.omittedSeconds > 0 &&
      impact.contacts.some(c => c.normalImpulse > 0 && c.time < supply.time),
      "The delayed display lost the impact, transfer or omitted time");
    world.impulse("tests", point(0.5, 0.5), impulse(0, 0.0002));
    return JSON.stringify([impact, observe(17)]);
  }
  const uninterrupted = continueMotion();
  function verifyRun(label: string) {
    const actual = continueMotion();
    if (actual === uninterrupted) return;
    let at = 0;
    while (uninterrupted[at] === actual[at]) at++;
    const detail = (record: string) => record.slice(Math.max(0, at - 72), at + 100);
    throw Error(label + " diverged: " + detail(actual) + " vs " + detail(uninterrupted));
  }
  world.commit(api.transfer("tests", { remove: { to: "bin", mass: "all" }, add: { from: "roll", mass: 0.002 } }));
  clock.turn(500);
  world.restore(saved);
  verifyRun("Replacement");

  draw([]);
  clock.turn(190);
  const retry = job("deploy", "Retry", actions);
  draw([retry, build, job("tests", "Checks")]);
  const main = frame(world), other = frame(camera);
  try {
    world.restore(saved);
    throw Error("Restored into a different geometry");
  } catch (error) {
    if (!(error instanceof api.MotionError)) throw error;
  }
  check(frame(world) === main && frame(camera) === other, "A refused restore displaced a live frame");
  const at = local(detail, 25, 12);
  await click(at);
  check(actions.join() === "Retry", "A refused restore lost the live action");

  draw([retry, build, tests]);
  const held = await hold(clock, at);
  world.restore(saved);
  check(world.presentation.get().state === "pending" && camera.presentation.get().state === "pending",
    "Restore left a camera on the abandoned sample");
  verifyRun("Refit");
  await held.release();
  check(actions.join() === "Retry", "The restored camera completed an obsolete press");
  await click(at);
  check(actions.join() === "Retry,Retry", "Restore revived the original action");
  saved.dispose();
  camera.dispose();
  world.dispose();
  detail.remove();
  root.remove();
}

function undoPin(device: Device) {
  const one = api.events<Impulse>(), both = api.events<Impulse>();
  function mount() {
    const root = host();
    const { world, clock, draw } = row(device, root);
    const drive = world.use(api.free("job"));
    world.use(api.kick("job", one), api.kick("job", both), api.kick("tests", both));
    draw([job("job", "Build"), job("tests", "Tests")]);
    return { root, world, clock, drive };
  }
  const { root, world, clock, drive } = mount(), free = mount();
  const history = world.record({ seconds: 1 });
  const pin = world.commit(api.replace(drive, api.hold("job")));
  one.emit(impulse(0.001, 0));
  both.emit(impulse(0, 0.001));
  clock.turn(0);
  free.clock.turn(0);
  check(part(world, "job").velocity.every(v => v === 0), "The pin allowed a push");
  history.undo(pin);
  clock.turn(0);
  check(part(world, "job").velocity.every(v => v > 0) &&
    JSON.stringify(frame(world).pieces) === JSON.stringify(frame(free.world).pieces),
    "Undo lost a fully or partially skipped push");
  history.redo(pin);
  clock.turn(0);
  check(part(world, "job").velocity.every(v => v === 0), "Reinstating the pin left a push");
  history.dispose();
  world.dispose();
  free.world.dispose();
  root.remove();
  free.root.remove();
}

async function reclaimHistory(device: Device) {
  const root = host();
  const { world, clock, draw } = row(device, root);
  const actions: string[] = [];
  const build = job("build", "Build");
  const drive = world.use();
  const nudge = (key: string) => api.strike(key, point(0.5, 0.5), impulse(0.0002, 0));
  draw([build, job("job", "Start", actions)]);
  const history = world.record({ seconds: 30 });
  const first = world.commit(nudge("build"));
  const release = world.commit(api.replace(drive, follow("job")));
  draw([build]);
  check(part(world, "job").status === "retiring", "Released job did not coast");
  clock.turn(40);
  draw([build, job("job", "Retry", actions), job("tests", "Tests")]);
  const later = world.commit(api.replace(drive, api.free("job")), nudge("job"), nudge("tests"));
  history.undo(first);
  clock.turn(0);
  const intact = frame(world);
  const retry = part(world, "job");
  check(part(world, "build").velocity[0] === 0 && retry.velocity[0] > 0 && part(world, "tests").velocity[0] > 0,
    "Replay lost the reclaimed job or the newly added Tests");
  // [LAW:behavior-not-structure] A static job leaves with its placement.
  // Omitting the edit that gave it a drive would send the later strike to
  // a new body with the same key.
  try {
    history.undo(release);
    throw Error("Undo redirected a strike to a different job");
  } catch (error) {
    if (!(error instanceof api.HistoryConflict)) throw error;
    check(error.dependent === later && error.target === "job", "Conflict named the wrong input");
  }
  check(frame(world) === intact, "A refused Undo changed the displayed frame");
  clock.turn(0);
  check(JSON.stringify(frame(world).pieces) === JSON.stringify(intact.pieces),
    "A refused Undo changed the solver behind the displayed frame");
  await click(local(root, retry.centre[0] * 1000, retry.centre[1] * 1000));
  check(actions.join() === "Retry", "A refused Undo lost the current action");
  history.dispose();
  world.dispose();
  root.remove();
}

// [LAW:behavior-not-structure] Each connection is its own edit. Undoing one
// leaves the world a run that never received it would reach, and a replay
// refuses a connection whose material changed at either end.
async function connectionHistory(device: Device) {
  const settings = { stiffness: 1, damping: 0.05, length: 0.03 };
  const left = api.spring({ key: "left", at: point(0.5, 0.5) }, { key: "vane", at: point(0.1, 0.5) }, settings);
  const right = api.spring({ key: "right", at: point(0.5, 0.5) }, { key: "vane", at: point(0.9, 0.5) }, settings);
  const strip = [job("left", "L"), job("vane", "Vane"), job("right", "R")];
  function mount() {
    const root = host();
    const { world, clock, draw } = row(device, root);
    world.use(api.hold("left"), api.hold("right"), api.free("vane"));
    const groups = [world.use(), world.use()] as const;
    draw(strip);
    return { root, world, clock, draw, groups };
  }
  const both = mount(), alone = mount();
  const history = both.world.record({ seconds: 30 });
  const first = both.world.commit(api.replace(both.groups[0], left));
  both.world.commit(api.replace(both.groups[1], right));
  alone.world.commit(api.replace(alone.groups[1], right));
  both.clock.turn(80);
  alone.clock.turn(80);
  check(part(both.world, "vane").spin !== part(alone.world, "vane").spin, "The two connections acted alike");
  history.undo(first);
  both.clock.turn(0);
  check(JSON.stringify(frame(both.world).pieces) === JSON.stringify(frame(alone.world).pieces),
    "Undoing one connection disturbed the other");
  history.dispose();

  const replay = both.world.record({ seconds: 30 });
  const replaced = both.world.commit(api.transfer("vane", { remove: { to: "bin", mass: "all" }, add: { from: "roll", mass: 0.001 } }));
  const tied = both.world.commit(api.replace(both.groups[0], left));
  both.clock.turn(20);
  const intact = frame(both.world);
  try {
    replay.undo(replaced);
    throw Error("Undo reconnected a spring to different material");
  } catch (error) {
    if (!(error instanceof api.HistoryConflict)) throw error;
    check(error.dependent === tied && error.target === "vane", "Conflict named the wrong connection or end");
  }
  check(frame(both.world) === intact, "A refused Undo changed the displayed frame");
  replay.dispose();
  for (const { world, root } of [both, alone]) {
    world.dispose();
    root.remove();
  }
}

// [LAW:behavior-not-structure] Undo and Redo bind each connection where the
// recorded input bound it, whichever input that was. Another admission or
// piece, or a lost joint, is a conflict that leaves the world untouched.
async function connectionReplay(device: Device) {
  type Mount = ReturnType<typeof mount>;
  const settings = { stiffness: 1, damping: 0.05, length: 0.03 };
  const end = (key: string, u: number) => ({ key, at: point(u, 0.5) });
  const tie = (u: number) => api.spring(end("left", 0.5), end("vane", u), settings);
  const strip = [job("left", "L"), job("vane", "Vane"), job("build", "Build")];
  function mount() {
    const root = host();
    const { world, clock, draw } = row(device, root);
    const drive = world.use(api.hold("left"), api.free("vane"));
    return { root, world, clock, draw, drive };
  }
  function close({ world, root }: Mount) {
    world.dispose();
    root.remove();
  }
  const motionOf = (w: Mount) => JSON.stringify(frame(w.world).pieces);
  function refused(w: Mount, run: () => void, dependent: Edit | null, why: string) {
    const intact = frame(w.world);
    try {
      run();
    } catch (error) {
      if (!(error instanceof api.HistoryConflict)) throw error;
      check(error.dependent === dependent && error.target === "vane", why + " named " + error.target);
      check(frame(w.world) === intact, why + " changed the displayed frame");
      return;
    }
    throw Error(why + " was allowed");
  }

  // A cut committed before the vane's first fit decides the piece each later
  // binding acts on: a spring installed after the fit, one waiting for it,
  // and one across the cut that Undo would fold into a single rigid body.
  const bindings: Array<[string, (w: Mount) => void]> = [
    ["an installed spring", (w) => { w.draw(strip); w.world.use(tie(0.8)); }],
    ["a waiting spring", (w) => { w.world.use(tie(0.8)); w.draw(strip); }],
    ["a spring across the cut", (w) => { w.draw(strip); w.world.use(api.spring(end("vane", 0.25), end("vane", 0.75), settings)); }],
  ];
  for (const [name, bind] of bindings) {
    const w = mount();
    const material = w.world.use();
    w.draw([job("left", "L"), job("build", "Build")]);
    const history = w.world.record({ seconds: 30 });
    const split = w.world.commit(api.replace(material, api.material("vane", { density: 1, cuts: [0.5] })));
    bind(w);
    w.clock.turn(20);
    refused(w, () => history.undo(split), null, "Undoing the cut under " + name);
    history.dispose();
    close(w);
  }

  // A full replacement's material is what a later binding acts on, whether
  // a committed replacement, a direct installation or a selector chose it.
  // An unrelated earlier edit still undoes.
  const choices: Array<[string, (w: Mount, group: ReturnType<World<string>["use"]>, on: { set(v: boolean): void }) => Edit | null]> = [
    ["a committed replacement", (w, group) => w.world.commit(api.replace(group, tie(0.5)))],
    ["a direct installation", (w) => { w.world.use(tie(0.5)); return null; }],
    ["a later selection", (w, _, on) => { on.set(true); return null; }],
  ];
  for (const [name, choose] of choices) {
    const w = mount();
    const group = w.world.use();
    const on = signal(false);
    w.world.select(on, (chosen) => (chosen ? [tie(0.5)] : []));
    w.draw(strip);
    const history = w.world.record({ seconds: 30 });
    const nudge = w.world.commit(api.strike("build", point(0.5, 0.5), impulse(0.0002, 0)));
    const replaced = w.world.commit(api.transfer("vane", { remove: { to: "bin", mass: "all" }, add: { from: "roll", mass: 0.001 } }));
    const dependent = choose(w, group, on);
    w.clock.turn(20);
    refused(w, () => history.undo(replaced), dependent, "Undoing the replacement under " + name);
    history.undo(nudge);
    w.clock.turn(0);
    check(part(w.world, "build").velocity[0] === 0 && part(w.world, "vane").velocity[1] !== 0,
      "An unrelated Undo failed after " + name);
    history.dispose();
    close(w);
  }

  // A change to a continuing spring's settings acts on that spring, by
  // whichever route it arrives, so it survives Undo of an earlier
  // replacement of the material under it. Restating the spring, reversing
  // its ends or changing an unrelated rule adds no dependency on that
  // material either. Moving the spring to another point is a new attachment.
  const stiff = { ...settings, stiffness: 2 };
  type Change = (w: Mount) => () => Edit | null;
  const committed = (...rules: Array<ReturnType<typeof tie>>): Change => (w) => {
    const group = w.world.use(tie(0.8));
    return () => w.world.commit(api.replace(group, ...rules));
  };
  const continuing: Array<[string, Change]> = [
    ["a committed stiffness", committed(api.spring(end("left", 0.5), end("vane", 0.8), stiff))],
    ["a selected stiffness", (w) => {
      const k = signal(1);
      w.world.select(k, (stiffness) => [api.spring(end("left", 0.5), end("vane", 0.8), { ...settings, stiffness })]);
      return () => (k.set(2), null);
    }],
    ["a live stiffness", (w) => {
      const k = signal(1);
      w.world.use(api.spring(end("left", 0.5), end("vane", 0.8), { ...settings, stiffness: k }));
      return () => (k.set(2), null);
    }],
    ["a committed damping", committed(api.spring(end("left", 0.5), end("vane", 0.8), { ...settings, damping: 0.5 }))],
    ["a committed length", committed(api.spring(end("left", 0.5), end("vane", 0.8), { ...settings, length: 0.06 }))],
    ["the same spring restated", committed(tie(0.8))],
    ["its ends reversed", committed(api.spring(end("vane", 0.8), end("left", 0.5), settings))],
    ["an unrelated rule beside it", committed(tie(0.8), api.grab("build"))],
  ];
  function retuned(change: Change, replace: boolean) {
    const w = mount();
    const later = change(w);
    w.draw(strip);
    const history = w.world.record({ seconds: 30 });
    w.clock.turn(20);
    const replaced = replace
      ? w.world.commit(api.transfer("vane", { remove: { to: "bin", mass: "all" }, add: { from: "roll", mass: 0.001 } }))
      : null;
    w.clock.turn(15);
    const edit = later();
    w.clock.turn(10);
    return { ...w, history, replaced, edit };
  }
  for (const [name, change] of continuing) {
    const live = retuned(change, true), control = retuned(change, false);
    const unchanged = retuned((w) => (w.world.use(tie(0.8)), () => null), false);
    live.history.undo(live.replaced!);
    for (const w of [live, control, unchanged]) w.clock.turn(0);
    check(motionOf(live) === motionOf(control), "Undoing the replacement under " + name + " lost what followed it");
    for (const w of [live, control, unchanged]) w.clock.turn(50);
    check(motionOf(live) === motionOf(control), "The run under " + name + " diverged after Undo");
    if (/stiffness|damping|length/.test(name))
      check(motionOf(control) !== motionOf(unchanged), "The change under " + name + " changed nothing");
    for (const w of [live, control, unchanged]) {
      w.history.dispose();
      close(w);
    }
  }

  // A refused Undo leaves the run exactly as one that never asked.
  const moved = retuned(committed(tie(0.7)), true), asked = retuned(committed(tie(0.7)), true);
  refused(asked, () => asked.history.undo(asked.replaced!), asked.edit, "Undoing the replacement under a moved point");
  for (const w of [moved, asked]) w.clock.turn(50);
  check(motionOf(asked) === motionOf(moved), "A refused Undo changed the run");
  for (const w of [moved, asked]) {
    w.history.dispose();
    close(w);
  }

  // Each step is an input 15 ms after the last, into an empty installation;
  // a step that returns null without acting keeps the same timeline.
  type Group = ReturnType<World<string>["use"]>;
  type Step = (w: Mount, group: Group) => Edit | null;
  function script(...steps: Step[]) {
    const w = mount();
    const group = w.world.use();
    w.draw(strip);
    const history = w.world.record({ seconds: 30 });
    const edits = steps.map((step) => {
      w.clock.turn(15);
      return step(w, group);
    });
    w.clock.turn(10);
    return { ...w, history, edits };
  }
  const swap = () => api.transfer("vane", { remove: { to: "bin", mass: "all" }, add: { from: "roll", mass: 0.001 } });
  const hang = (stiffness: number | ReturnType<typeof signal<number>>) =>
    api.spring(end("left", 0.5), end("vane", 0.8), { ...settings, stiffness });
  const idle: Step = () => null;
  const swapped: Step = (w) => w.world.commit(swap());
  const swappedAndHung: Step = (w, group) => w.world.commit(swap(), api.replace(group, hang(1)));
  const hangs: Step = (w, group) => w.world.commit(api.replace(group, hang(1)));
  const rehung = (stiffness: number): Step => (w, group) => w.world.commit(api.replace(group, hang(stiffness)));
  const closeAll = (...worlds: Array<ReturnType<typeof script>>) => {
    for (const w of worlds) {
      w.history.dispose();
      close(w);
    }
  };

  // A restatement can become a material change in the other history.
  for (const [name, claims] of [
    ["drive", [api.hold("vane")]],
    ["grab", [api.free("vane"), api.grab("vane")]],
    ["surface", [api.free("vane"), api.solid("vane", { friction: 0, restitution: 0 })]],
  ] as const) {
    const w = mount();
    w.draw(strip);
    const history = w.world.record({ seconds: 30 });
    const apply = () => api.replace(w.drive, api.hold("left"), ...claims);
    const a = w.world.commit(swap(), apply());
    const b = w.world.commit(apply());
    w.clock.turn(10);
    refused(w, () => history.undo(a), b, "Replaying a " + name + " change on different material");
    history.undo(b);
    history.undo(a);
    history.redo(a);
    history.redo(b);
    history.dispose();
    close(w);
  }
  for (const route of ["use", "select"]) {
    const w = mount();
    const on = signal(false);
    w.world.select(on, enabled => enabled ? [api.grab("vane")] : []);
    w.draw(strip);
    const history = w.world.record({ seconds: 30 });
    const replaced = w.world.commit(swap());
    if (route === "use") w.world.use(api.grab("vane"));
    else on.set(true);
    w.clock.turn(10);
    refused(w, () => history.undo(replaced), null, "Replaying a grab through " + route + " on different material");
    history.dispose();
    close(w);
  }
  {
    const w = mount();
    w.draw(strip);
    const history = w.world.record({ seconds: 30 });
    const release = w.world.commit(api.replace(w.drive, api.hold("left")));
    w.world.use(api.hold("vane"));
    w.clock.turn(10);
    refused(w, () => history.undo(release), null, "Restoring a drive under another live owner");
    history.dispose();
    close(w);
  }

  // B really attached at 0.8, but replay would find that spring already
  // there and mistake B for mere tuning.
  for (const [name, rules] of [["moved", [tie(0.7)]], ["removed", []]] as const) {
    const away: Step = (w, group) => w.world.commit(swap(), api.replace(group, ...rules));
    const back = script(hangs, away, rehung(2));
    refused(back, () => back.history.undo(back.edits[1]!), back.edits[2]!,
      "Undoing the edit that " + name + " the spring before B reattached it");
    closeAll(back);

    const w = mount();
    const group = w.world.use(...rules);
    w.draw(strip);
    const history = w.world.record({ seconds: 30 });
    const a = w.world.commit(swap(), api.replace(group, hang(1)));
    history.undo(a);
    w.clock.turn(15);
    const b = w.world.commit(api.replace(group, hang(2)));
    w.clock.turn(10);
    refused(w, () => history.redo(a), b, "Redoing an installation over a later attachment");
    history.dispose();
    close(w);
  }

  // A spring one edit installed along with new material exists only because
  // of that edit. A later input that restates or retunes it bound nothing new
  // when accepted, but replayed without that edit it would bind the spring to
  // the earlier material. Undo refuses, naming that input and the vane, and
  // the run and every later input, Undo and Redo go on as if never asked.
  for (const stiffness of [1, 2]) {
    const why = "Undoing the material and spring under a spring " + (stiffness === 1 ? "restated" : "retuned");
    const asked = script(swappedAndHung, rehung(stiffness)), control = script(swappedAndHung, rehung(stiffness));
    refused(asked, () => asked.history.undo(asked.edits[0]!), asked.edits[1]!, why);
    const same = (step: string) => check(motionOf(asked) === motionOf(control), why + ": " + step + " diverged");
    for (const w of [asked, control]) w.clock.turn(50);
    same("the run");
    const nudges = [asked, control].map((w) => w.world.commit(api.strike("build", point(0.5, 0.5), impulse(0.0002, 0))));
    for (const w of [asked, control]) w.clock.turn(10);
    same("a later input");
    [asked, control].forEach((w, i) => w.history.undo(nudges[i]!));
    for (const w of [asked, control]) w.clock.turn(0);
    same("a later Undo");
    [asked, control].forEach((w, i) => w.history.redo(nudges[i]!));
    for (const w of [asked, control]) w.clock.turn(10);
    same("a later Redo");
    closeAll(asked, control);
  }

  // Installed in an edit of its own, the spring can be undone first: the
  // retune then installs it, on the same material, as if it had come alone.
  // Undoing the material under it is refused alike.
  const split = script(swapped, hangs, rehung(2)), alone = script(swapped, idle, rehung(2));
  split.history.undo(split.edits[1]!);
  for (const w of [split, alone]) w.clock.turn(0);
  check(motionOf(split) === motionOf(alone), "Undoing the spring did not leave the retune to install it");
  refused(split, () => split.history.undo(split.edits[0]!), split.edits[2]!, "Undoing the material under a retune");
  closeAll(split, alone);

  // With nothing after it to bind the spring, Undo removes the spring with
  // its material, as if neither had come. A reading that tunes the spring
  // installs nothing of its own.
  const k = signal(1), unread = signal(1);
  const tuned = script((w, group) => w.world.commit(swap(), api.replace(group, hang(k))), () => (k.set(2), null));
  const never = script(idle, () => (unread.set(2), null));
  tuned.history.undo(tuned.edits[0]!);
  for (const w of [tuned, never]) w.clock.turn(0);
  check(motionOf(tuned) === motionOf(never), "Undoing the spring's only installation left a spring");
  closeAll(tuned, never);

  // A spring committed while the vane awaits its fit binds at that fit. An
  // unrelated earlier Undo replays the wait and the binding, and Undo of the
  // spring itself leaves the vane hanging free, though the fit recorded
  // where the spring's ends bound.
  function awaiting(nudged: boolean, tied: boolean) {
    const w = mount();
    const group = w.world.use();
    w.draw([job("left", "L"), job("build", "Build")]);
    const history = w.world.record({ seconds: 30 });
    const nudge = nudged ? w.world.commit(api.strike("build", point(0.5, 0.5), impulse(0.0002, 0))) : null;
    const spring = tied ? w.world.commit(api.replace(group, tie(0.8))) : null;
    w.draw(strip);
    w.clock.turn(40);
    return { ...w, history, nudge, spring };
  }
  const waited = awaiting(true, true), still = awaiting(false, true), loose = awaiting(false, false);
  check(motionOf(still) !== motionOf(loose), "The waiting spring never bound at the fit");
  waited.history.undo(waited.nudge!);
  for (const w of [waited, still, loose]) w.clock.turn(0);
  check(motionOf(waited) === motionOf(still), "An unrelated Undo changed how the waiting spring bound");
  waited.history.undo(waited.spring!);
  waited.clock.turn(0);
  check(motionOf(waited) === motionOf(loose), "Undoing the spring left the vane held");
  for (const w of [waited, still, loose]) {
    w.history.dispose();
    close(w);
  }

  // Undoing a released spring restores the load it carried all along, with
  // a later drive change intact. Redo releases it at its original instant.
  function hung(release: boolean) {
    const w = mount();
    const drive = w.world.use(api.hold("right"));
    const left = w.world.use(tie(0.1));
    w.world.use(api.spring(end("right", 0.5), end("vane", 0.9), settings));
    w.draw([job("left", "L"), job("vane", "Vane"), job("right", "R")]);
    const history = w.world.record({ seconds: 30 });
    w.clock.turn(60);
    const cut = release ? w.world.commit(api.replace(left)) : null;
    w.clock.turn(20);
    w.world.commit(api.replace(drive, api.free("right")));
    w.clock.turn(80);
    return { ...w, history, cut, left };
  }
  const live = hung(true), kept = hung(false), released = hung(true);
  check(motionOf(live) !== motionOf(kept), "Releasing one spring changed nothing");
  live.history.undo(live.cut!);
  live.clock.turn(0);
  kept.clock.turn(0);
  check(motionOf(live) === motionOf(kept), "Undo did not restore the spring's load as if never released");
  live.history.redo(live.cut!);
  live.clock.turn(0);
  released.clock.turn(0);
  check(motionOf(live) === motionOf(released), "Redo did not release the spring at its original instant");

  // A checkpoint under load restores each owner's spring once. A fork runs
  // apart from the live world and calls no application action.
  const saved = kept.world.checkpoint();
  const control = hung(false);
  kept.world.commit(api.replace(kept.left));
  kept.clock.turn(50);
  kept.world.restore(saved);
  kept.clock.turn(0);
  check(motionOf(kept) === motionOf(control), "Restore lost or doubled a spring");
  const before = frame(kept.world);
  const branch = saved.fork();
  const ahead = branch.advance(0.1);
  branch.dispose();
  check(frame(kept.world) === before && ahead.pieces.length === before.pieces.length, "A fork disturbed the live world");
  kept.clock.turn(100);
  control.clock.turn(100);
  check(motionOf(kept) === motionOf(control), "The restored springs diverged");
  saved.dispose();
  for (const w of [live, kept, released, control]) {
    w.history.dispose();
    close(w);
  }
}

async function pieceHistory(device: Device) {
  const root = host();
  const { world, clock, draw } = row(device, root);
  const push = api.events<Impulse>();
  const material = world.use();
  world.use(follow("job"), api.grab("job"), api.kick("job", push), api.kick("tests", push));
  const tests = job("tests", "Tests");
  draw([tests]);
  const gestures: Edit[] = [];
  const history = world.record({ seconds: 3, onGesture: edit => gestures.push(edit) });
  const split = world.commit(api.replace(material, api.material("job", { density: 1, cuts: [0.5] })));
  draw([tests, job("job", "Build")]);
  const hand = await hold(clock, local(root, 62, 12));
  await hand.move(0, 12);
  await hand.release();
  const [drag] = gestures;
  check(drag, "Expected a drag on the left piece");
  try {
    history.undo(split);
    throw Error("A drag on the left piece was redirected to the whole sheet");
  } catch (error) {
    if (!(error instanceof api.HistoryConflict)) throw error;
    check(error.dependent === drag && error.target === "job", "Lost the dependent drag");
  }
  history.undo(drag);
  const hit = world.commit(api.strike("job", point(0.75, 0.5), impulse(0.001, 0)));
  clock.turn(0);
  const struck = frame(world);
  try {
    history.undo(split);
    throw Error("Strike on the right piece was redirected to the whole sheet");
  } catch (error) {
    if (!(error instanceof api.HistoryConflict)) throw error;
    check(error.dependent === hit && frame(world) === struck, "Lost the original strike");
  }

  // Job expires before a paint. Tests receives the push both with and
  // without the earlier strike on Job.
  draw([tests]);
  clock.elapse(190);
  push.emit(impulse(0, 0.001));
  clock.turn(0);
  const speed = part(world, "tests").velocity[1];
  history.undo(hit);
  clock.turn(0);
  check(speed > 0 && part(world, "tests").velocity[1] === speed, "Expiry blocked an unrelated edit");
  history.dispose();
  world.dispose();
  root.remove();
}

async function bindingChanges(device: Device) {
  const root = host();
  root.className = "release";
  const rack = root.appendChild(document.createElement("div"));
  const button = rack.appendChild(document.createElement("button"));
  const other = rack.appendChild(document.createElement("button"));
  button.textContent = "Send";
  other.textContent = "Inspect";
  const actions: string[] = [];
  const clock = handClock(0);
  const layout = api.elements<string>(root, clock.clock);
  const world = motion(layout, device, (w) => w.use(follow("send"), follow("inspect")));
  const action = caller.observable({ name: "Send", generation: 1 });
  function change(name: string) {
    action.name = name;
    action.generation++;
  }
  button.onclick = () => actions.push(action.name + " " + button.textContent);
  const unbind = layout.bind("send", button, caller.observe(() => action.generation));
  layout.bind("inspect", other);
  layout.commit("controls");
  clock.turn(0);
  await nextFrame();
  clock.turn(0);

  const idle = frame(world);
  layout.commit("controls");
  check(!clock.pending() && frame(world) === idle, "An identical parent render woke a sleeping world");
  const at = centre(button);
  await mouse({ type: "mousePressed", ...at, button: "left", buttons: 1 });
  caller.runInAction(() => {
    change("Inspect");
    change("Send");
  });
  clock.turn(0);
  await mouse({ type: "mouseReleased", ...at, button: "left", buttons: 0 });
  check(!actions.length, "A new generation inherited a press");
  await mouse({ type: "mousePressed", ...at, button: "left", buttons: 1 });
  button.textContent = "Mail";
  layout.commit("controls");
  clock.turn(0);
  await mouse({ type: "mouseReleased", ...at, button: "left", buttons: 0 });
  check(actions.join() === "Send Mail", "Label-only replacement lost a press or activated stale content");
  await nextFrame();
  clock.turn(0);
  const focused = frame(world);
  other.focus();
  await Promise.resolve();
  clock.turn(0);
  check(frame(world).revision === focused.revision + 1, "Moving focus committed more than once");

  world.impulse("send", point(0.5, 0.5), impulse(0.001, 0));
  clock.turn(25);
  const moving = part(world, "send");
  root.style.height = "0";
  layout.commit("controls");
  clock.turn(0);
  check(world.presentation.get().state === "stale", "A camera without area claimed a successful presentation");
  root.style.height = "120px";
  world.retry();
  clock.turn(0);
  check(
    part(world, "send").velocity[0] === moving.velocity[0] && moving.velocity[0] > 0,
    "Restoring a panel reset momentum",
  );
  button.style.textDecoration = "underline";
  layout.commit("controls");
  check(
    world.presentation.get().state === "failed" && !root.hasAttribute("data-motion-presented"),
    "Unsupported text decoration was hidden",
  );
  button.style.textDecoration = "";
  layout.commit("controls");
  clock.turn(0);
  check(part(world, "send").velocity[0] === moving.velocity[0], "A rejected drawing destroyed momentum");
  unbind();
  button.remove();
  await Promise.resolve();
  clock.turn(0);
  check(part(world, "send").status === "retiring", "Removing a ref left a live button");
  const revision = frame(world).revision;
  caller.runInAction(() => change("Inspect"));
  clock.turn(0);
  check(frame(world).revision === revision, "A removed control still observes actions");
  world.dispose();
  root.remove();
}

async function reflow(device: Device) {
  const root = host(),
    panel = host(600, 168);
  panel.className = "release";
  const strip = row(device, root);
  const clock = handClock(0);
  const ui = caller.panel(panel, device, clock.clock);
  ui.world.use(api.grab("deploy"));
  const actions: string[] = [];
  const build = job("build", "Build linux x86_64 : passed".padEnd(27), actions);
  const deploy = job("deploy", "Deploy to production".padEnd(22), actions);
  const tests = job("tests", "Tests\n24/24", actions);
  function render(jobs: Job[]) {
    ui.render(jobs);
    clock.turn(0);
    return strip.draw(jobs.map((j) => ({ ...j, label: j.label.replace("\n", " ") })));
  }
  render([build, deploy]);
  const original = panel.querySelectorAll("button")[1]!;
  original.focus();
  await nextFrame();
  clock.turn(0);
  const panelStart = part(ui.world, "deploy"),
    stripStart = part(strip.world, "deploy");
  const fit = render([build, tests, deploy]);
  check(
    fit.lines.length === 1 && fit.spansByKey.get("deploy")![0]!.row === 0 && original.offsetTop > 0,
    "The 60-column intervention did not wrap only the panel",
  );
  clock.turn(50);
  strip.clock.turn(50);
  const moved = part(ui.world, "deploy");
  check(
    moved.centre[1] > panelStart.centre[1] && part(strip.world, "deploy").centre[1] === stripStart.centre[1],
    "The wrong layout pulled the control down",
  );
  check(document.activeElement === original, "Refit replaced the focused node");
  await key("Enter");
  check(actions.join() === deploy.label, "Enter did not reach the original action");
  panel.querySelector("button")!.focus();
  await key("Tab");
  check(document.activeElement === panel.querySelectorAll("button")[1], "Tab left the original host order");
  original.hidden = true;
  ui.layout.commit("release");
  clock.turn(0);
  check(part(ui.world, "deploy").status === "clipped", "Clipping removed a member");
  original.hidden = false;
  ui.layout.commit("release");
  clock.turn(0);
  check(part(ui.world, "deploy").velocity[1] === moved.velocity[1], "Clip/reveal reset motion");
  await nextFrame();
  clock.turn(0);
  const before = part(ui.world, "deploy");
  // The newly inserted tests can cover the middle during this crossing.
  const grip = local(panel, (before.centre[0] + 0.4 * before.size[0]) * 1000, before.centre[1] * 1000);
  await click(grip);
  check(
    actions.join(",") === [deploy.label, deploy.label].join(",") && document.activeElement === original,
    "The press missed the moving Deploy button " +
      JSON.stringify({ actions, before, state: ui.world.presentation.get().state }),
  );
  actions.length = 0;
  clock.turn(0);
  await mouse({ type: "mousePressed", ...grip, button: "left", buttons: 1 });
  // Compare on a whole number of solver ticks. A refit between ticks
  // first finishes the elapsed fraction under the previous forces.
  ui.render([build, tests]);
  clock.turn(50);
  const falling = part(ui.world, "deploy");
  check(falling.status === "retiring" && falling.centre[1] > before.centre[1], "Removal kept the layout drive");
  ui.render([build, tests, deploy]);
  clock.turn(0);
  const back = part(ui.world, "deploy");
  check(
    back.status === "fitted" &&
      back.centre[1] === falling.centre[1] &&
      back.velocity[1] === falling.velocity[1],
    "Rapid reclaim lost continuity " + JSON.stringify({ falling, back }),
  );
  await mouse({ type: "mouseReleased", ...grip, button: "left", buttons: 0 });
  check(actions.length === 0, "A reclaimed body inherited a press " + JSON.stringify(actions));
  ui.render([build, tests]);
  clock.turn(190);
  check(!frame(ui.world).pieces.some((p) => p.key === "deploy"), "Retirement ran on capped simulation time");
  ui.render([build, tests, deploy]);
  clock.turn(0);
  check(part(ui.world, "deploy").velocity[1] === 0, "A late reentry inherited velocity");
  const button = panel.querySelectorAll("button")[2]!;
  let duplicate = "";
  try {
    ui.layout.bind("deploy", button);
  } catch (error) {
    duplicate = String(error);
  }
  check(
    duplicate.includes("Duplicate") && frame(ui.world).pieces.length === 3,
    "Duplicate DOM binding disturbed the working group",
  );
  await send("Emulation.setDeviceMetricsOverride", {
    width: 1280,
    height: 700,
    deviceScaleFactor: 1.5,
    mobile: false,
  });
  try {
    panel.style.transformOrigin = "top left";
    panel.style.transform = "scale(0.8)";
    panel.style.width = "720px";
    await nextFrame();
    await nextFrame();
    clock.turn(0);
    settle(clock, "The resized panel");
    const current = part(ui.world, "deploy");
    const canvasWidth = panel.querySelector("canvas")!.width;
    check(
      canvasWidth === 1080 && Math.abs(current.centre[1] - panelStart.centre[1]) < 1e-6,
      "DPR or CSS scaling changed the host coordinates " +
        JSON.stringify({ canvasWidth, current, dpr: devicePixelRatio }),
    );
    await click(centre(button));
    check(actions.at(-1) === deploy.label, "The resized control did not pick its own pixels");
  } finally {
    await send("Emulation.clearDeviceMetricsOverride", {});
  }
  panel.style.removeProperty("transform");
  ui.render([deploy, tests, build]);
  clock.turn(40);
  check(part(ui.world, "deploy").velocity[0] < 0, "Reorder with unchanged sizes did not move its target");
  button.appendChild(document.createElement("strong"));
  ui.layout.commit("release");
  check(
    ui.world.presentation.get().state === "failed" && !panel.hasAttribute("data-motion-presented"),
    "Unsupported content hid the real button",
  );
  ui.dispose();
  strip.world.dispose();
  check(!clock.pending() && !panel.querySelector("canvas"), "React teardown left a display running");
  panel.remove();
  root.remove();
}

function hiddenDeadline(device: Device) {
  const root = host();
  const commits = signal<RichCommit<string>>({ state: "pending" });
  let now = 0,
    ids = 0,
    draws = 0,
    fits = 0;
  const scheduled = new Map<number, { tick: () => void; due: number }>();
  const hostClock: DisplayClock = {
    document: Object.assign(new EventTarget(), { visibilityState: "hidden" as const }),
    performance: { now: () => now },
    requestAnimationFrame() {
      throw Error("The hidden panel relied on requestAnimationFrame");
    },
    cancelAnimationFrame() {
      throw Error("Unexpected animation frame");
    },
    setTimeout(tick, delay) {
      scheduled.set(++ids, { tick, due: now + delay });
      return ids;
    },
    clearTimeout(id) {
      scheduled.delete(id);
    },
  };
  function turn(expected: number) {
    const first = [...scheduled].sort((a, b) => a[1].due - b[1].due)[0];
    check(first && first[1].due === expected, "Wrong panel deadline " + JSON.stringify([expected, first]));
    scheduled.delete(first[0]);
    now = expected;
    first[1].tick();
  }
  const world = motion(rich(root, commits, displayClock(hostClock)), device, (w) => w.use(follow("job")));
  const validityWake = displayWake(hostClock, hostClock.performance.now, fitOnce);
  const label = new RichText(" Awake ", { end: "", style: "#ffffff on #2244bb" });
  const content = {
    edgeStyle: label.edgeStyle.bind(label),
    *render(options: RenderOptions) {
      draws++;
      if (now < 200) options.onValidity?.({ validFrom: 0, validUntil: 0.2 });
      else yield* label.render(options);
    },
  };
  function fitOnce() {
    const validity = drawingValidity();
    const fit = FlexStrip.fit([{ key: "job", content }], {
      maxWidth: 60,
      colorSystem: ColorDepth.TRUECOLOR,
      frame: { time: now / 1000, host: root },
      ...validity.options,
    });
    commits.set({
      state: "ready",
      revision: ++fits,
      selection: "panel",
      fit,
      geometry: { cellPx: [10, 24], originPx: [0, 0] },
      action: () => null,
    });
    validityWake.request(1000 * validity.deadline(fit.segments));
  }
  fitOnce();
  turn(8);
  check(frame(world).pieces.length === 0 && draws === 1, "A hidden hold grew material or rendered twice");
  turn(200);
  turn(208);
  check(
    frame(world).pieces.length === 1 && Number(draws) === 2 && fits === 2 && !scheduled.size,
    "The host lost a hidden deadline or kept waking",
  );
  world.impulse("job", point(0.5, 0.5), impulse(0.001, 0));
  turn(216);
  turn(224);
  check(part(world, "job").velocity[0] > 0 && scheduled.size === 1, "The active panel lost its timer");
  validityWake.dispose();
  world.dispose();
  check(!scheduled.size, "Hidden timer leaked");
  root.remove();
}

// [LAW:behavior-not-structure] A press on a physical cut names one piece,
// and its action and grip both belong to that piece. At a cut on a cell
// boundary the right piece owns its leftmost cell and the left piece its
// last, including its edge exposed once the right piece moves away. At
// 7.8 px the ray meets the right piece where its crossing reads
// 54.599999999999994 px, short of the 54.6 px cell boundary.
async function cutEdge(device: Device) {
  for (const cellWidth of [10, 7.8]) {
    const name = cellWidth + " px cells";
    const root = host(128, 32);
    const clock = handClock(0);
    const commits = signal<RichCommit<"job">>({ state: "pending" });
    const world = motion(rich(root, commits, clock.clock), device, (w) =>
      w.use(follow("job"), api.grab("job"), api.material("job", { density: 1, cuts: [0.7] })),
    );
    const cells: number[] = [];
    commits.set({
      state: "ready",
      revision: 1,
      selection: "edge",
      fit: FlexStrip.fit(
        [{ key: "job" as const, content: new RichText("0123456789", { end: "", style: "#ffffff on #1546c6" }) }],
        { maxWidth: 10, colorSystem: ColorDepth.TRUECOLOR },
      ),
      geometry: { originPx: [0, 0], cellPx: [cellWidth, 20] },
      action: (_, _row, column) => ({ generation: 1, activate: () => void cells.push(column) }),
    });
    clock.turn(0);
    const edge = local(root, Math.fround(0.7 * 10 * cellWidth), 10);
    const rest = frame(world).pieces.map((p) => p.centre[1]);
    check(rest.length === 2, name + ": expected two pieces");

    // A click moves nothing, so the pull that follows meets the same face.
    const press = await hold(clock, edge);
    await press.release();
    check(cells.join() === "7", name + ": the right piece's press activated cell " + cells);
    const pull = await hold(clock, edge);
    await pull.move(0, 8);
    await pull.move(0, 8);
    const pulled = frame(world).pieces.map((p) => p.centre[1]);
    await pull.release();
    check(pulled[1]! > rest[1]! && pulled[0] === rest[0], name + ": the grip held another piece " + pulled);
    settle(clock, name + " after the pull");

    // Strike the right piece out of the way, then press the exposed edge.
    world.impulse("job", point(0.9, 0.5), impulse(0, 0.005));
    clock.turn(12);
    check(frame(world).pieces[1]!.centre[1] > 0.03, name + ": the right piece stayed in view");
    cells.length = 0;
    const exposed = await hold(clock, edge);
    await exposed.release();
    check(cells.join() === "6", name + ": the left piece's exposed edge activated cell " + cells);
    world.dispose();
    root.remove();
  }
}

// [LAW:behavior-not-structure] A solid rectangle is solid at every size. A
// spring to a point beside the diagonal its two faces share attaches, and a
// resize keeps it attached. A four-cell vane 56 px wide once had that point
// between its faces: the spring was refused, and a 55 to 56 px resize let
// the vane fall free.
function solidVane(device: Device) {
  function hung(cellWidth: number) {
    const root = host(128, 32);
    const clock = handClock(0);
    const commits = signal<RichCommit<"hook" | "vane">>({ state: "pending" });
    const world = motion(rich(root, commits, clock.clock), device, (w) => w.use(api.hold("hook"), api.free("vane")));
    let revision = 0;
    const draw = (width: number) =>
      commits.set({
        state: "ready",
        revision: ++revision,
        selection: "vane",
        fit: FlexStrip.fit(
          [
            { key: "hook" as const, content: new RichText("H", { end: "", style: "#ffffff on #c62333" }) },
            { key: "vane" as const, content: new RichText("VANE", { end: "", style: "#ffffff on #1546c6" }) },
          ],
          { maxWidth: 10, colorSystem: ColorDepth.TRUECOLOR },
        ),
        geometry: { originPx: [0, 0], cellPx: [width, 22] },
        action: () => ({ generation: 1, activate() {} }),
      });
    draw(cellWidth);
    clock.turn(0);
    const spring = world.use(api.spring({ key: "hook", at: point(0.5, 0.5) }, { key: "vane", at: point(0.3, 0.3) }, { stiffness: 10, damping: 0.05, length: 0.001 }));
    return { world, root, clock, draw, spring };
  }
  type Vane = ReturnType<typeof hung>;
  // A display turn admits at most 100 ms of simulation, so the time a fall
  // took is read from the frames. Over it, free fall from rest drops the
  // vane g t² / 2, and a spring that holds it lets it swing a small part.
  const fall = ({ world, clock }: Vane) => {
    const start = frame(world).simulatedSeconds, from = part(world, "vane").centre[1];
    for (let turn = 0; turn < 3; turn++) clock.turn(100);
    const seconds = frame(world).simulatedSeconds - start;
    return { seconds, drop: part(world, "vane").centre[1] - from, free: (9.81 * seconds ** 2) / 2 };
  };
  const close = (...vanes: Vane[]) => vanes.forEach(({ world, root }) => (world.dispose(), root.remove()));
  for (const cellWidth of [13.75, 14, 14.25]) {
    const vane = hung(cellWidth);
    const { drop, free } = fall(vane);
    check(drop < free / 4, "A spring at (0.3, 0.3) on a " + 4 * cellWidth + " px vane did not hold it (dropped " + drop + " of " + free + " m)");
    close(vane);
  }
  // Two vanes move alike up to a 55 to 56 px resize, and one loses its
  // spring just before it. Over the same simulated time after, the loose one
  // falls freely, so the one still hanging has held its spring.
  const intact = hung(13.75), loose = hung(13.75);
  for (const vane of [intact, loose]) fall(vane);
  check(JSON.stringify(frame(intact.world).pieces) === JSON.stringify(frame(loose.world).pieces), "The two vanes moved apart before the resize");
  loose.spring();
  for (const vane of [intact, loose]) {
    vane.draw(14);
    vane.clock.turn(0);
  }
  const [held, fell] = [intact, loose].map(fall);
  check(held!.seconds === fell!.seconds && frame(intact.world).simulatedSeconds === frame(loose.world).simulatedSeconds,
    "The two vanes simulated different times");
  check(fell!.drop > (3 * fell!.free) / 4, "The vane released before the resize did not fall free (dropped " + fell!.drop + " of " + fell!.free + " m)");
  check(held!.drop < held!.free / 4, "Resizing the vane from 55 to 56 px released its spring (dropped " + held!.drop + " of " + held!.free + " m)");
  close(intact, loose);
}

export async function layouts(device: Device) {
  solidVane(device);
  await cutEdge(device);
  hiddenDeadline(device);
  await joined(device);
  await membership(device);
  await rowEdge(device);
  await grips(device);
  await failedGripEdit(device);
  await undoDrag(device);
  await packedRow(device);
  undoCollision(device);
  await checkpointCollision(device);
  await reclaimHistory(device);
  await connectionHistory(device);
  await pieceHistory(device);
  await connectionReplay(device);
  undoPin(device);
  await bindingChanges(device);
  await reflow(device);
}
