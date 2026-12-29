import {
  centre,
  click,
  handClock,
  key,
  mouse,
  nextFrame,
  send,
  type Point,
} from "./runner";
import type {
  DisplayClock,
  Installation,
  Observation,
  Operation,
  Piece,
} from "../../packages/motion/src/index";
import { drawingValidity } from "../../src/render/frame-validity";
import type {
  Clock,
  Device,
  Elements,
  Geometry,
  Impulse,
  View,
  World,
  RichCommit,
  Setup,
} from "../../packages/motion/src/index";
import type { RenderOptions } from "@promptctl/rich-js";

interface Job {
  id: string;
  label: string;
  run(): void;
}
declare const caller: Pick<
  typeof import("@promptctl/rich-js"),
  | "RichText"
  | "FlexStrip"
  | "ColorDepth"
  | "SEPARATOR_STYLES"
  | "DEFAULT_TERMINAL_THEME"
> & {
  api: typeof import("../../packages/motion/src/index");
  observe: typeof import("../../packages/motion/src/mobx").observe;
  observable: typeof import("mobx").observable;
  runInAction: typeof import("mobx").runInAction;
  pinJob(world: World<string>): readonly [Operation<string>, Operation<string>];
  suspendLoad(w: Setup<string>): {
    load: { set(n: number): void };
    modulus: { set(n: number): void };
  };
  typePress(w: Setup<string>): {
    coast: Operation<string>;
    retract: Operation<string>;
    unlatch: Operation<string>;
  };
  stamped(frame: Observation<string>): boolean;
  heatRow(w: Setup<string>): {
    ambient: { set(n: number): void };
    sparks: import("../../packages/motion/src/index").Population;
  };
  badge(w: Setup<string>, key: string): Installation<string>;
  switchDrawings(w: World<string>): {
    retireWhenSeated(): void;
    dispose(): void;
  };
  ruptureSupport(w: Setup<string>): {
    strength: { set(n: number): void };
    toughness: { set(n: number): void };
  };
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
const {
  motion,
  follow,
  signal,
  rich,
  displayClock,
  displayWake,
  point,
  impulse,
} = api;
function check(ok: unknown, message: string): asserts ok {
  if (!ok) throw Error(message);
}

export function frame<K>(view: View<K>) {
  const shown = view.presentation.get();
  if (shown.state === "failed" || shown.state === "stale") throw shown.error;
  if (shown.state !== "current")
    throw Error("Expected a current layout, found " + shown.state);
  return shown.frame;
}

function part(view: View<string>, key: string) {
  const piece = frame(view).pieces.find((p) => p.key === key);
  if (!piece) throw Error("Missing material for " + key);
  return piece;
}

export function host(width = 600, height = 120) {
  const root = document.body.appendChild(document.createElement("div"));
  root.style.cssText =
    "position:relative;width:" + width + "px;height:" + height + "px";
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
  await mouse({
    type: "mousePressed",
    ...at,
    button: "left",
    buttons: 1,
    clickCount: 1,
  });
  clock.turn(12);
  return {
    async move(dx: number, dy: number) {
      point = { x: at.x + dx, y: at.y + dy };
      await mouse({ type: "mouseMoved", ...point, button: "left", buttons: 1 });
      clock.turn(12);
    },
    release: () =>
      mouse({
        type: "mouseReleased",
        ...point,
        button: "left",
        buttons: 0,
        clickCount: 1,
      }),
  };
}

export function settle(clock: ReturnType<typeof handClock>, what: string) {
  for (let i = 0; i < 25 && clock.pending(); i++) clock.turn(60);
  check(!clock.pending(), what + " kept requesting frames");
}

export function pixel(root: HTMLElement, x: number, y: number) {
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

function row(
  device: Device,
  root: HTMLElement,
  geometry: Geometry = { originPx: [0, 0], cellPx: [10, 24] },
) {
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
    selection: string | null = "release",
    maxWidth = 60,
  ) {
    const fit = FlexStrip.fit(
      jobs.map(({ id, label }, i) => ({
        key: id,
        content: new RichText(label, {
          end: "",
          style: "#ffffff on " + (i === 0 ? "#c62333" : "#1546c6"),
        }),
      })),
      { maxWidth, separator, colorSystem: ColorDepth.TRUECOLOR },
    );
    commits.set({
      state: "ready",
      revision: ++revision,
      fit,
      selection,
      terminal: caller.DEFAULT_TERMINAL_THEME,
      geometry,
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
  check(
    Math.abs(area - (11 * 10 * 24) / 1e6) < 1e-8,
    "Double-counted a shared join: " + area,
  );
  check(
    pixel(root, 51, 12)[0]! > 150 &&
      pixel(root, 58, 2)[2]! > 150 &&
      pixel(root, 1, 12)[3] === 0,
    "A shared arrow or its leading notch was lost",
  );
  await click(local(root, 52, 12));
  await click(local(root, 58, 2));
  await click(local(root, 65, 12));
  check(
    actions.join() === "deploy/0/6",
    "A join claimed an action or shifted its neighbor",
  );
  const initial = frame(world);
  const detail = world.view(other, 1.5);
  check(
    !clock.pending() &&
      frame(detail).sample === initial.sample &&
      frame(detail).pieces === initial.pieces,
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
    frame(world).pieces === frame(detail).pieces &&
      pixel(root, 64, 10)[3] === 0,
    "A camera stepped the solver or a gap stayed filled",
  );
  other.style.width = "0";
  clock.turn(18);
  check(
    detail.presentation.get().state === "stale" &&
      frame(world).sample > initial.sample,
    "A failed camera broke its peer",
  );
  root.style.width = "0";
  clock.turn(16);
  check(
    !clock.pending() && world.presentation.get().state === "stale",
    "Unavailable views kept drawing",
  );
  other.style.width = "840px";
  detail.retry();
  const recovered = frame(detail);
  check(
    clock.pending() === 1,
    "Restoring just the camera left the simulation paused",
  );
  clock.turn(16);
  check(
    frame(detail).sample > recovered.sample,
    "Camera stayed on an old sample",
  );
  root.style.width = "600px";
  world.retry();
  const again = world.presentation.subscribe(() => {
    if (world.presentation.get().state !== "current") return;
    again();
    world.impulse("deploy", point(0.6, 0.38), impulse(0.001, 0));
  });
  clock.turn(16);
  check(
    frame(detail).pieces === frame(world).pieces,
    "Recovered camera is behind",
  );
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
    Math.abs(
      frame(world).pieces.reduce((s, p) => s + p.mass, 0) -
        (12 * 10 * 24) / 1e6,
    ) < 1e-8,
    "Plain seam was counted twice",
  );
  await click(local(root, 55, 12));
  check(actions.at(-1) === "build/0/2", "Plain divider took a click");
  const ragged = [job("build", " ABCDE\n X"), job("deploy", "  B  ")];
  draw(ragged, undefined, actions, "two lines");
  check(
    Math.abs(part(world, "build").mass - (8 * 10 * 24) / 1e6) < 1e-8 &&
      pixel(root, 65, 10)[3] === 0,
    "Ragged label filled a hole",
  );
  await click(local(root, 15, 35));
  await click(local(root, 35, 35));
  check(
    actions.slice(-2).join() === "build/1/1,deploy/1/3",
    "Lost the second row's final anchors " + actions,
  );
  let duplicate = "";
  try {
    draw([list[0]!, list[0]!]);
  } catch (e) {
    duplicate = String(e);
  }
  check(
    duplicate.includes("Duplicate FlexStrip key") &&
      frame(world).pieces.length === 2,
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
  check(
    actions.join() === " Build ",
    "New press could not reach the reclaimed material",
  );
  const held = await hold(clock, grip);
  await held.move(0, 12);
  check(
    part(world, "build").velocity[1] > 0,
    "The strip did not pick up Build",
  );
  draw([]);
  clock.turn(190);
  draw(jobs);
  await held.move(0, -8);
  await held.release();
  check(
    actions.join() === " Build " &&
      !clock.pending() &&
      part(world, "build").velocity[1] === 0,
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
  check(
    part(world, "build").velocity[0] === moving.velocity[0],
    "Zero columns lost momentum",
  );
  draw([]);
  clock.turn(50);
  draw(jobs, undefined, undefined, "release", 0);
  clock.turn(160);
  check(
    part(world, "build").status === "clipped",
    "An old retirement expired after readmission",
  );
  draw([]);
  check(
    part(world, "build").status === "retiring" &&
      !root.hasAttribute("data-motion-presented"),
    "Removing a clipped control restored paint or kept membership",
  );
  world.dispose();
  root.remove();
}

// [LAW:behavior-not-structure] Keep a real press on the shorter row's end
// across changes in cell size. Only taking the cell away ends capture.
async function rowEdge(device: Device) {
  const root = host(128, 64),
    clock = handClock(0);
  const commits = signal<RichCommit<"job">>({ state: "pending" });
  const world = motion(rich(root, commits, clock.clock), device, (w) =>
    w.use(
      follow("job"),
      api.grab("job"),
      api.material("job", { density: 1, cuts: [0.5] }),
    ),
  );
  let revision = 0,
    captured = false;
  root.addEventListener("gotpointercapture", () => {
    captured = true;
  });
  root.addEventListener("lostpointercapture", () => {
    captured = false;
  });
  function draw(width: number, upper = "XXX") {
    const content = new RichText(upper + "\nYYYY", {
      end: "",
      style: "#ffffff on #1546c6",
    });
    commits.set({
      state: "ready",
      revision: ++revision,
      selection: "edge",
      fit: FlexStrip.fit([{ key: "job", content }], {
        maxWidth: 20,
        colorSystem: ColorDepth.TRUECOLOR,
      }),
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
    check(
      captured,
      "Rescaling the same row to " + width + " px cells released the drag",
    );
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
    {
      name: "RichJS",
      world: strip.world,
      clock: strip.clock,
      root: detail,
      zoom: magnification,
      render: strip.draw,
    },
    {
      name: "React",
      world: ui.world,
      clock,
      root: panel,
      zoom: 1,
      render: ui.render,
    },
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
    const aim = (x: number, y: number) =>
      local(root, x * 1000 * zoom, y * 1000 * zoom);
    const edge = aim(start.centre[0] + 0.35 * start.size[0], start.centre[1]);

    // Both releases hit the original cell. Only the excursion in CSS pixels differs.
    for (const distance of [2, 4]) {
      const press = await hold(clock, edge);
      await press.move(0, distance);
      await press.move(0, 0);
      await press.release();
      clock.turn(12);
      check(
        actions.join() === deploy.label,
        name + " misclassified " + distance + " px of travel " + actions,
      );
    }
    actions.length = 0;
    settle(clock, name + " after the short drag");

    const pull = await hold(clock, edge);
    for (const dy of [8, 16, 24]) await pull.move(0, dy * zoom);
    render([build, deploy]);
    clock.turn(0);
    for (const dy of [32, 40, 48, 56, 64, 72, 80])
      await pull.move(0, dy * zoom);
    const lifted = part(world, "deploy");
    await pull.release();
    clock.turn(12);
    const flying = part(world, "deploy");
    check(
      lifted.centre[1] > start.centre[1] &&
        flying.centre[1] > lifted.centre[1] &&
        flying.angle > 0,
      name +
        " lost the edge throw across reorder " +
        JSON.stringify({ lifted, flying }),
    );

    // [LAW:behavior-not-structure] Catch the visible control as it returns
    // and make it change direction again.
    clock.turn(60);
    const returning = part(world, "deploy");
    check(
      returning.velocity[1] < 0,
      name + " never started returning " + JSON.stringify(returning),
    );
    const caught = await hold(clock, aim(...returning.centre));
    for (const dy of [8, 16, 24, 32, 40]) await caught.move(0, dy * zoom);
    // The panel has committed a new revision, but has not painted it yet.
    // Pointer capture must still release its constraint in that interval.
    render([build, deploy]);
    await caught.release();
    clock.turn(0);
    check(
      part(world, "deploy").velocity[1] > 0 && !actions.length,
      name + " missed the catch or clicked",
    );
    peer.clock.turn(12);
    check(
      frame(peer.world) === idle && !peer.clock.pending(),
      name + " drag woke " + peer.name,
    );
    settle(clock, name + " after release");
    const back = part(world, "deploy");
    check(
      Math.abs(back.centre[0] - targetX) < 1e-6 &&
        Math.abs(back.centre[1] - start.centre[1]) < 1e-6,
      name + " returned to the wrong layout " + JSON.stringify(back),
    );
    const held = await hold(clock, aim(...back.centre));
    await held.move(0, 12 * zoom);
    const resume = world.suspend();
    await held.release();
    check(
      !clock.pending() && !actions.length,
      name + " woke or activated during suspension",
    );
    resume();
    settle(clock, name + " after suspension");
    check(
      part(world, "deploy").centre[1] === back.centre[1],
      name + " retained a suspended grip",
    );
  }

  const resting = part(strip.world, "deploy");
  const centrePx = local(
    detail,
    resting.centre[0] * 1000 * magnification,
    resting.centre[1] * 1000 * magnification,
  );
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
  check(
    part(strip.world, "deploy").centre[1] === loaded.centre[1],
    "Restore lost the loaded spring",
  );
  await hand.move(0, 64);
  const resumed = part(strip.world, "deploy");
  check(
    resumed.centre[1] > loaded.centre[1] &&
      resumed.centre[1] === continued.centre[1] &&
      resumed.velocity[1] === continued.velocity[1] &&
      frame(camera).pieces === frame(strip.world).pieces,
    "The restored hand changed the next pull or lost a camera",
  );
  await hand.release();
  settle(strip.clock, "restored grip release");
  try {
    strip.world.restore(saved);
    throw Error("Restore reattached a released pointer");
  } catch (error) {
    if (!(error instanceof api.MotionError)) throw error;
  }
  saved.dispose();
  check(
    !actions.length &&
      !strip.clock.pending() &&
      part(strip.world, "deploy").centre[1] === resting.centre[1],
    "Releasing the restored grip activated Deploy or left it under load",
  );

  // A grip can be holding a load even when the shared sample is idle.
  const pulled = await hold(strip.clock, centrePx);
  await pulled.move(0, 32);
  settle(strip.clock, "loaded camera grip");
  check(
    part(strip.world, "deploy").centre[1] > resting.centre[1],
    "Expected a loaded grip",
  );
  detail.style.width = "0";
  camera.retry();
  await pulled.release();
  check(
    camera.presentation.get().state === "stale" && strip.clock.pending() === 1,
    "Losing a grip in one camera left its healthy peer asleep",
  );
  settle(strip.clock, "release into the surviving view");
  check(
    part(strip.world, "deploy").centre[1] === resting.centre[1],
    "The survivor retained the grip",
  );
  ui.dispose();
  strip.world.dispose();
  check(
    !clock.pending() && !strip.clock.pending(),
    "Closing the fitted views woke their displays",
  );
  panel.remove();
  detail.remove();
  root.remove();
}

// [LAW:behavior-not-structure] A tilted corner must clear the row too.
function edges({ size: [w, h], centre: [, y], angle }: Piece<string>) {
  const half =
    (Math.abs(w * Math.sin(angle)) + Math.abs(h * Math.cos(angle))) / 2;
  return { top: y - half, bottom: y + half };
}

async function packedRow(device: Device) {
  const bar = host(),
    panel = host(600, 168),
    detail = host(600, 168);
  panel.className = "release";
  const strip = row(device, bar);
  const panelClock = handClock(0);
  const ui = caller.panel(panel, device, panelClock.clock);
  for (const { name, world, clock, root, render } of [
    {
      name: "RichJS",
      world: strip.world,
      clock: strip.clock,
      root: bar,
      render: strip.draw,
    },
    {
      name: "React",
      world: ui.world,
      clock: panelClock,
      root: panel,
      render: ui.render,
    },
  ]) {
    const actions: string[] = [];
    const a = job("build", "Build", actions);
    const b = job("tests", "Tests", actions);
    const c = job("deploy", "Ship!", actions);
    const jobs = [a, b, c];
    world.use(
      api.grab(a.id),
      ...jobs.map(({ id }) => api.solid(id, { friction: 0.3, restitution: 0 })),
    );
    render(jobs);
    clock.turn(0);
    const camera = world.view(detail, 1.5);
    const pose = ({ id }: Job) => part(world, id);
    // Equal-width labels let each host supply its own three slots.
    const slots = jobs.map(pose);
    const at = (slot: Piece<string>) =>
      local(root, slot.centre[0] * 1000, slot.centre[1] * 1000);
    const first = at(slots[0]!),
      last = at(slots[2]!);
    const dx = last.x - first.x;
    const dy = 2 * slots[0]!.size[1] * 1000;
    const across = Array.from({ length: 16 }, (_, i) => (dx * (i + 1)) / 16);

    const push = await hold(clock, first);
    const pair = (one: string, two: string) => [one, two].sort().join();
    const impacts = new Set<string>();
    for (const x of across) {
      await push.move(x, 0);
      const { contacts } = frame(world);
      check(
        contacts === frame(camera).contacts,
        name + " cameras disagreed about contact",
      );
      for (const { a, b, normalImpulse } of contacts)
        if (normalImpulse > 0) impacts.add(pair(a.key, b.key));
      check(
        pose(a).centre[0] < pose(b).centre[0] &&
          pose(b).centre[0] < pose(c).centre[0],
        name + " pulled straight through a solid neighbor",
      );
    }
    check(
      impacts.has(pair(a.id, b.id)) && impacts.has(pair(b.id, c.id)),
      name + " did not transmit the push through the row " + [...impacts],
    );
    await push.release();
    settle(clock, name + " after the blocked pull");
    camera.dispose();

    const pull = await hold(clock, first);
    const clear = () =>
      edges(pose(a)).top >
      Math.max(edges(pose(b)).bottom, edges(pose(c)).bottom);
    for (let step = 1; step <= 8 && !clear(); step++)
      await pull.move(0, (dy * step) / 8);
    check(clear(), name + " could not lift Build clear of the row");
    const order = [b, c, a];
    render(order);
    clock.turn(0);
    check(
      clear() && pose(a).centre[0] < pose(b).centre[0],
      name + " jumped across the row on refit",
    );
    for (const x of across) {
      await pull.move(x, dy);
      check(
        clear(),
        name +
          " crossed without clearance " +
          JSON.stringify(frame(world).pieces),
      );
    }
    settle(clock, name + " at the opening");
    check(
      clear() && pose(a).centre[0] > pose(c).centre[0],
      name + " never passed the last neighbor",
    );
    await pull.move(dx, 0);
    await pull.release();
    settle(clock, name + " after reorder");
    check(!actions.length, name + " activated a job during a drag");
    for (const [i, job] of order.entries()) {
      const point = at(pose(job)),
        slot = at(slots[i]!);
      check(
        Math.hypot(point.x - slot.x, point.y - slot.y) < 0.5,
        name +
          " missed the new slot for " +
          job.id +
          " " +
          JSON.stringify(pose(job)),
      );
    }
    await click(last);
    check(
      actions.join() === a.label,
      name + " lost the reordered action " + actions,
    );
    settle(clock, name + " after activation");
    moveStop(name, world, clock, render);
    await printLetter(name, world, clock, root, render);
    await bendGate(name, world, clock, root, render);
  }
  ui.dispose();
  strip.world.dispose();
  detail.remove();
  panel.remove();
  bar.remove();
}

// The lower part of the bent button lies outside the host's rectangle.
// Real pointer input there must reach the painted ink, through both adapters.
async function bendGate(
  name: string,
  world: World<string>,
  clock: ReturnType<typeof handClock>,
  root: HTMLElement,
  render: (jobs: Job[]) => void,
) {
  const { load, modulus } = caller.suspendLoad(world);
  const actions: string[] = [];
  render([
    job("bracket", "Pin"),
    job("gate", "Release gate", actions),
    job("weight", "Run"),
    job("reset", "Reset", actions),
  ]);
  await nextFrame();
  await nextFrame();
  clock.turn(0);
  const gate = part(world, "gate");
  const x = (gate.centre[0] + gate.size[0] / 4) * 1000;
  const y = edges(gate).bottom * 1000 + 4;
  const at = local(root, x, y);
  check(
    !pixel(root, x, y)[3],
    name + " already filled the space below the gate",
  );
  const weight = () => part(world, "weight").centre[1];
  const start = weight();
  for (let i = 0; i < 6; i++) clock.turn(100);
  const loaded = weight();
  const stress = frame(world).deformations.find((d) => d.key === "gate");
  check(
    stress?.withinLimit && stress.energy > 0 && loaded > start + 0.01,
    name +
      " did not load the strip " +
      JSON.stringify({ start, loaded, stress }),
  );
  check(pixel(root, x, y)[3], name + " left a hole on the gate");
  await click(at);
  check(
    actions.join() === "Release gate",
    name + " lost the bent action " + actions,
  );
  const hand = await hold(clock, at);
  await hand.move(0, 12);
  clock.turn(40);
  await hand.release();
  load.set(0);
  clock.turn(35);
  const reset = part(world, "reset").centre;
  await click(local(root, reset[0] * 1000, reset[1] * 1000));
  check(
    actions.join() === "Release gate,Reset",
    name + " lost the independent button during release",
  );
  modulus.set(210000);
  for (let i = 0; i < 45 && clock.pending(); i++) clock.turn(100);
  check(
    weight() < loaded - 0.005 && !clock.pending(),
    name + " did not recover and sleep",
  );
}

// [LAW:behavior-not-structure] The same punch can print, miss, or shift
// the block. Compare the README's operations from one moving checkpoint.
async function printLetter(
  name: string,
  world: World<string>,
  clock: ReturnType<typeof handClock>,
  root: HTMLElement,
  render: (jobs: Job[]) => void,
) {
  const actions: string[] = [];
  const impressions: string[] = [];
  const { coast, retract, unlatch } = caller.typePress(world);
  const letter = "[ A ]";
  const draw = (ink: string) =>
    render([
      job("bed", "Press"),
      job("letter", letter, actions),
      job("block", ink, impressions),
    ]);
  draw("[   ]");
  // Let the browser deliver the new buttons' initial ResizeObserver fit
  // before the hand clock paints the action that will receive the click.
  await nextFrame();
  await nextFrame();
  clock.turn(0);
  const punch = () => part(world, "letter");
  const at = ({ centre: [x, y] }: Piece<string>) =>
    local(root, x * 1000, y * 1000);
  const home = punch().centre[0];
  const destination = part(world, "block").centre[0];
  // A weld under pressure can flex slightly. Measure print registration
  // in the host's CSS pixels, including on the restored stroke.
  const shift = (block: Piece<string>) =>
    Math.round((block.centre[0] - destination) * api.pixelsPerMetre);
  clock.turn(100);
  clock.turn(100);
  const speed = punch().velocity[0];
  check(
    speed > 0.04 && frame(world).driveWork > 0 && !caller.stamped(frame(world)),
    name + " failed to accelerate the punch across the gap",
  );
  await click(at(punch()));
  clock.turn(0);
  check(actions.join() === letter, name + " missed the moving letter");
  const saved = world.checkpoint();
  function trial(edit?: Operation<string>) {
    const branch = saved.fork();
    try {
      if (edit) branch.commit(edit);
      const flight = branch.advance(0.2);
      check(
        !caller.stamped(flight),
        name + " stamped before reaching the block",
      );
      const end = branch.advance(0.5);
      return {
        punch: flight.pieces.find((p) => p.key === "letter")!,
        block: end.pieces.find((p) => p.key === "block")!,
        printed: caller.stamped(end),
        struck: end.contacts.some(
          (c) =>
            c.normalImpulse > 0 &&
            [c.a.key, c.b.key].sort().join(":") === "block:letter",
        ),
      };
    } finally {
      branch.dispose();
    }
  }
  const miss = trial(retract),
    print = trial(),
    slide = trial(unlatch),
    free = trial(coast);
  check(
    miss.punch.velocity[0] < 0 && !miss.printed && !miss.struck,
    name + " printed with the punch retracted",
  );
  check(
    Math.abs(free.punch.velocity[0] - speed) < 1e-5,
    name + " changed coasting momentum",
  );
  check(
    print.struck && print.printed && shift(print.block) === 0,
    name + " missed the latched block " + JSON.stringify(print),
  );
  check(
    slide.struck && slide.printed && shift(slide.block) > 1,
    name + " failed to push the unlatched block " + JSON.stringify(slide),
  );

  const history = world.record({ limit: 1 });
  world.commit(coast);
  history.undo();
  clock.turn(100);
  check(punch().velocity[0] > speed, name + " undo lost the punch drive");
  history.redo();
  clock.turn(0);
  check(punch().velocity[0] === speed, name + " redo kicked the letter");
  history.dispose();
  clock.turn(100);
  clock.turn(100);
  check(
    JSON.stringify(punch()) === JSON.stringify(free.punch),
    name + " diverged from the coasting fork",
  );
  world.restore(saved);
  world.commit(unlatch);
  clock.turn(100);
  clock.turn(100);
  check(
    JSON.stringify(punch()) === JSON.stringify(slide.punch),
    name + " diverged from the unlatched fork",
  );
  for (let i = 0; i < 5 && !caller.stamped(frame(world)); i++) clock.turn(100);
  check(caller.stamped(frame(world)), name + " missed the live impression");
  draw(letter);
  world.commit(retract);
  clock.turn(100);
  const block = part(world, "block");
  check(shift(block) > 1, name + " left the block latched");
  await click(at(block));
  check(
    impressions.join() === letter,
    name + " lost the imprint on the moving block",
  );
  world.restore(saved);
  saved.dispose();
  world.commit(retract);
  clock.turn(100);
  clock.turn(100);
  check(
    JSON.stringify(punch()) === JSON.stringify(miss.punch),
    name + " failed to restore the loaded press",
  );

  world.commit(coast);
  clock.turn(0);
  const [x, y] = punch().centre;
  const hand = await hold(clock, at(punch()));
  await hand.move(18, 20);
  clock.turn(80);
  check(
    punch().centre[0] > x + 0.005 && Math.abs(punch().centre[1] - y) < 0.001,
    name + " lost the punch rail during the pull",
  );
  // Press through the 75 mm gap by hand. Keep the grip until the letter
  // bears on the block, since a predicted collision can still leave a gap.
  await hand.move(95, 20);
  for (let i = 0; i < 10 && !caller.stamped(frame(world)); i++) clock.turn(50);
  check(caller.stamped(frame(world)), name + " hand stroke missed the block");
  await hand.release();
  check(
    actions.length === 1 && impressions.length === 1,
    name + " replayed an action",
  );
  world.commit(retract);
  settle(clock, name + " on the return stroke");
  check(
    Math.abs(punch().centre[0] - home) < 0.001,
    name + " punch did not return to its seat",
  );
  check(
    shift(part(world, "block")) === 0,
    name + " failed to restore the latch",
  );
}

function moveStop(
  name: string,
  world: World<string>,
  clock: ReturnType<typeof handClock>,
  render: (jobs: Job[]) => void,
) {
  const { speed, started, finished, locked } = caller.movingStop(world);
  const stop = job("stop", "Pause"),
    work = job("job", "Build");
  const x = () => part(world, "stop").centre[0];
  render([stop, work]);
  clock.turn(0);
  const start = x(),
    target = part(world, "job").centre[0];
  render([work, stop]);
  clock.turn(50);
  check(
    Math.abs(x() - start - 0.01) < 1e-6,
    name + " missed the initial 0.2 m/s",
  );
  speed.set(0.4);
  // [LAW:behavior-not-structure] Vertical momentum isolates both kicks from the horizontal refit.
  started.emit(impulse(0, 0.0002));
  finished.emit(impulse(0, 0.0002));
  clock.turn(0);
  const kicked = part(world, "job");
  check(
    Math.abs(kicked.velocity[1] * kicked.mass - 0.0004) < 1e-8,
    name + " lost a kick during the speed change",
  );
  clock.turn(50);
  check(
    Math.abs(x() - start - 0.03) < 1e-6,
    name + " did not double the speed in flight",
  );
  // [LAW:no-ambient-temporal-coupling] The lock's selector was registered
  // first. It must take the job from the spring in one change, in either direction.
  locked.set(true);
  clock.turn(0);
  const held = part(world, "job").centre;
  check(Math.abs(held[0] - start) > 0.001, name + " missed the job in flight");
  clock.turn(50);
  const pinned = part(world, "job").centre;
  check(
    Math.hypot(pinned[0] - held[0], pinned[1] - held[1]) < 1e-6,
    name + " failed to pin the job",
  );
  locked.set(false);
  settle(clock, name + " after the speed change");
  check(
    Math.abs(part(world, "job").centre[0] - start) < 1e-6,
    name + " lost the job's layout target on unlock",
  );
  check(
    Math.abs(x() - target) < 1e-6,
    name + " changed the destination with the speed",
  );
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
    world.commit(
      api.transfer("build", { add: { from: "stock", mass: 0.001 } }),
    );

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
          api.transfer("build", {
            remove: { to: "bin", mass: "all" },
            add: { from: "roll", mass: 0.0005 },
          }),
          api.transfer("build", { remove: { to: "bin", mass: 0.001 } }),
        );
        throw Error("Withdrew more than the replacement weighed");
      } catch (error) {
        if (
          !(error instanceof api.MotionError) ||
          !error.message.includes("Removal")
        )
          throw error;
      }
      stop();
      check(
        !published &&
          world.presentation.get() === before &&
          clock.pending() === 1,
        "A failed replacement published or displaced the pending frame",
      );
    }
    clock.turn(60);
    const { pieces, exchanges, simulatedSeconds, omittedSeconds } =
      frame(world);
    check(
      exchanges.length === 1 &&
        exchanges[0]?.incoming?.source === "stock" &&
        omittedSeconds > 0,
      "The delayed frame lost its supply or its time limit",
    );
    const loaded = part(world, "build");
    push.emit(impulse(0.001, 0));
    await hand.move(0, 64);
    const pulled = frame(world).pieces;
    check(
      part(world, "build").centre[1] > loaded.centre[1] &&
        part(world, "tests").velocity[0] > 0,
      "The next pull or the original kick recipient was lost",
    );
    await hand.release();
    clock.turn(12);
    const released = frame(world).pieces;
    world.dispose();
    root.remove();
    return JSON.stringify({
      pieces,
      exchanges,
      simulatedSeconds,
      omittedSeconds,
      pulled,
      released,
    });
  }
  // [LAW:behavior-not-structure] Only one hand encounters the failed edit.
  const control = await pull(false);
  check(
    (await pull(true)) === control,
    "The failed replacement changed the next frame, pull or release",
  );
}

async function resizeBeforePull(device: Device) {
  async function pull(resize: boolean) {
    const root = host();
    const { world, clock, draw } = row(device, root);
    world.use(api.grab("build"));
    const width = (cells: number) => draw([job("build", "X".repeat(cells))]);
    // Both bodies keep the original mass and centre during the refit.
    // Compare pressing the same material point on either side of it.
    width(4);
    if (!resize) width(8);
    await mouse({
      type: "mousePressed",
      ...local(root, resize ? 30 : 40, 12),
      button: "left",
      buttons: 1,
    });
    if (resize) width(8);
    const target = local(root, 40, 36);
    await mouse({ type: "mouseMoved", ...target, button: "left", buttons: 1 });
    clock.turn(12);
    const piece = part(world, "build");
    await mouse({
      type: "mouseReleased",
      ...target,
      button: "left",
      buttons: 0,
    });
    world.dispose();
    root.remove();
    return piece;
  }
  const direct = await pull(false),
    refitted = await pull(true);
  check(
    direct.spin > 0 && Math.abs(refitted.spin - direct.spin) < 1e-5,
    "A press at three quarters width moved across the centre before the first pull " +
      JSON.stringify([direct.spin, refitted.spin]),
  );
}

function recordedCollision(device: Device) {
  const root = host();
  const { world, clock, draw } = row(device, root);
  const release = caller.pinJob(world);
  const fit = (label: string) =>
    draw([job("job", label), job("tests", "Tests")]);
  fit("Build");
  function refused(run: () => void) {
    const before = frame(world);
    try {
      run();
      throw Error("Accepted an unavailable rollback");
    } catch (error) {
      if (!(error instanceof api.MotionError)) throw error;
      check(frame(world) === before, "A refused change replaced the frame");
    }
  }
  const tiny = world.record({ limit: 2, maxBytes: 1 });
  refused(() => world.commit(...release));
  check(!tiny.canUndo, "An oversized commit consumed an entry");
  tiny.dispose();
  const history = world.record({ limit: 2 });
  world.commit(...release);
  clock.turn(24);
  const struck = part(world, "tests");
  check(struck.velocity[0] > 0, "Tests never received the collision");
  history.undo();
  clock.turn(0);
  check(
    part(world, "tests").velocity[0] === 0 &&
      !history.canUndo &&
      history.canRedo,
    "Undo kept the impact",
  );
  const hit = api.strike("job", point(0.5, 0.5), impulse(0.0001, 0));
  refused(() => world.commit(hit));
  fit("Builder");
  refused(() => history.redo());
  check(history.canRedo, "Failed edit or mismatched layout consumed redo");
  fit("Build");
  history.redo();
  clock.turn(0);
  check(
    part(world, "tests").velocity[0] === struck.velocity[0],
    "Redo lost the impact",
  );
  world.commit(hit);
  world.commit(hit);
  history.undo();
  history.undo();
  clock.turn(0);
  refused(() => history.undo());
  world.commit(hit);
  check(
    !history.canRedo && history.canUndo,
    "A new commit retained the abandoned future",
  );
  history.dispose();
  clock.turn(0);
  refused(() => history.undo());
  world.dispose();
  root.remove();
}

async function checkpointCollision(device: Device) {
  const root = host(),
    detail = host();
  const { world, clock, draw } = row(device, root);
  const release = caller.pinJob(world);
  const actions: string[] = [];
  const build = job("job", "Build"),
    tests = job("tests", "Tests");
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
    const {
      members,
      pieces,
      contacts,
      exchanges,
      simulatedSeconds,
      omittedSeconds,
    } = frame(world);
    check(
      frame(camera).pieces === pieces && frame(camera).contacts === contacts,
      "The second camera missed the restored sample",
    );
    return {
      members,
      pieces,
      contacts,
      exchanges,
      simulatedSeconds,
      omittedSeconds,
      pending: clock.pending(),
    };
  }
  function continueMotion() {
    const impact = observe(60);
    const [supply] = impact.exchanges;
    check(
      impact.exchanges.length === 1 &&
        supply?.incoming?.source === "stock" &&
        impact.omittedSeconds > 0 &&
        impact.contacts.some(
          (c) => c.normalImpulse > 0 && c.time < supply.time,
        ),
      "The delayed display lost the impact, transfer or omitted time",
    );
    world.impulse("tests", point(0.5, 0.5), impulse(0, 0.0002));
    return JSON.stringify([impact, observe(17)]);
  }
  const uninterrupted = continueMotion();
  function verifyRun(label: string) {
    const actual = continueMotion();
    if (actual === uninterrupted) return;
    let at = 0;
    while (uninterrupted[at] === actual[at]) at++;
    const detail = (record: string) =>
      record.slice(Math.max(0, at - 72), at + 100);
    throw Error(
      label + " diverged: " + detail(actual) + " vs " + detail(uninterrupted),
    );
  }
  world.commit(
    api.transfer("tests", {
      remove: { to: "bin", mass: "all" },
      add: { from: "roll", mass: 0.002 },
    }),
  );
  clock.turn(500);
  world.restore(saved);
  verifyRun("Replacement");

  draw([]);
  clock.turn(190);
  const retry = job("deploy", "Retry", actions);
  draw([retry, build, job("tests", "Checks")]);
  const main = frame(world),
    other = frame(camera);
  try {
    world.restore(saved);
    throw Error("Restored into a different geometry");
  } catch (error) {
    if (!(error instanceof api.MotionError)) throw error;
  }
  check(
    frame(world) === main && frame(camera) === other,
    "A refused restore displaced a live frame",
  );
  const at = local(detail, 25, 12);
  await click(at);
  check(actions.join() === "Retry", "A refused restore lost the live action");

  draw([retry, build, tests]);
  const held = await hold(clock, at);
  world.restore(saved);
  check(
    world.presentation.get().state === "pending" &&
      camera.presentation.get().state === "pending",
    "Restore left a camera on the abandoned sample",
  );
  verifyRun("Refit");
  await held.release();
  check(
    actions.join() === "Retry",
    "The restored camera completed an obsolete press",
  );
  await click(at);
  check(
    actions.join() === "Retry,Retry",
    "Restore revived the original action",
  );
  saved.dispose();
  camera.dispose();
  world.dispose();
  detail.remove();
  root.remove();
}

function connectionHistory(device: Device) {
  const settings = { stiffness: 1, damping: 0.05, length: 0.03 };
  const left = api.spring(
    { key: "left", at: point(0.5, 0.5) },
    { key: "vane", at: point(0.1, 0.5) },
    settings,
  );
  const right = api.spring(
    { key: "right", at: point(0.5, 0.5) },
    { key: "vane", at: point(0.9, 0.5) },
    settings,
  );
  const strip = [job("left", "L"), job("vane", "Vane"), job("right", "R")];
  function mount() {
    const root = host();
    const { world, clock, draw } = row(device, root);
    world.use(api.hold("left"), api.hold("right"), api.free("vane"));
    const groups = [world.use(), world.use()] as const;
    draw(strip);
    return { root, world, clock, draw, groups };
  }
  const both = mount(),
    alone = mount();
  for (const w of [both, alone])
    w.world.commit(api.replace(w.groups[1], right));
  const history = both.world.record({ limit: 2 });
  both.world.commit(api.replace(both.groups[0], left));
  for (const w of [both, alone]) w.clock.turn(80);
  const pieces = (world: World<string>) => JSON.stringify(frame(world).pieces);
  const loaded = pieces(both.world);
  check(
    part(both.world, "vane").spin !== part(alone.world, "vane").spin,
    "The two connections acted alike",
  );
  history.undo();
  both.clock.turn(80);
  check(
    pieces(both.world) === pieces(alone.world),
    "Undoing the last connection disturbed the other",
  );
  history.redo();
  both.clock.turn(0);
  check(pieces(both.world) === loaded, "Redo lost the two springs' load");
  const saved = both.world.checkpoint(),
    branch = saved.fork();
  const ahead = branch.advance(0.1);
  branch.dispose();
  check(pieces(both.world) === loaded, "A fork moved the live springs");
  both.world.commit(
    api.transfer("vane", {
      remove: { to: "bin", mass: "all" },
      add: { from: "roll", mass: 0.001 },
    }),
  );
  both.world.commit(api.replace(both.groups[0]));
  both.clock.turn(50);
  check(pieces(both.world) !== loaded, "Cutting the spring changed nothing");
  both.world.restore(saved);
  both.clock.turn(100);
  check(
    pieces(both.world) === JSON.stringify(ahead.pieces),
    "Restored spring loads diverged from the fork",
  );
  saved.dispose();
  history.dispose();
  for (const { world, root } of [both, alone]) {
    world.dispose();
    root.remove();
  }
}

function rollbackSettings(device: Device) {
  for (const route of ["commit", "select", "reading"]) {
    const root = host(),
      { world, clock, draw } = row(device, root);
    world.use(api.hold("hook"), api.free("tag"));
    const stiffness = signal(1);
    const hang = (k: number | typeof stiffness) =>
      api.spring(
        { key: "hook", at: point(0.5, 0.5) },
        { key: "tag", at: point(0.5, 0.5) },
        { stiffness: k, damping: 0.05, length: 0.03 },
      );
    const owner = route === "commit" ? world.use(hang(1)) : undefined;
    if (route === "select") world.select(stiffness, (k) => [hang(k)]);
    if (route === "reading") world.use(hang(stiffness));
    draw([job("hook", "Hook"), job("tag", "Tag")]);
    const original = part(world, "tag");
    const history = world.record({ limit: 2 });
    world.commit(
      api.transfer("tag", {
        remove: { to: "bin", mass: "all" },
        add: { from: "roll", mass: 0.002 },
      }),
    );
    clock.turn(50);
    if (owner) world.commit(api.replace(owner, hang(2)));
    else stiffness.set(2);
    clock.turn(25);
    const loaded = frame(world);
    if (owner) {
      history.undo();
    } else {
      // An application reading is external to a physical commit.
      try {
        history.undo();
        throw Error(route + " silently restored an obsolete stiffness");
      } catch (error) {
        if (!(error instanceof api.MotionError)) throw error;
      }
      check(
        frame(world) === loaded && history.canUndo && !history.canRedo,
        route + " refused rewind changed the world or consumed the entry",
      );
      stiffness.set(1);
    }
    history.undo();
    clock.turn(0);
    check(
      part(world, "tag").mass === original.mass,
      route + " lost the original material",
    );
    history.redo();
    if (owner) history.redo();
    clock.turn(0);
    check(
      JSON.stringify(frame(world).pieces) === JSON.stringify(loaded.pieces),
      route + " failed to restore the replacement's motion",
    );
    history.dispose();
    world.dispose();
    root.remove();
  }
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
  const world = motion(layout, device, (w) =>
    w.use(follow("send"), follow("inspect")),
  );
  const action = caller.observable({ name: "Send", generation: 1 });
  function change(name: string) {
    action.name = name;
    action.generation++;
  }
  button.onclick = () => actions.push(action.name + " " + button.textContent);
  const unbind = layout.bind(
    "send",
    button,
    caller.observe(() => action.generation),
  );
  layout.bind("inspect", other);
  layout.commit("controls");
  clock.turn(0);
  await nextFrame();
  clock.turn(0);

  const idle = frame(world);
  layout.commit("controls");
  check(
    !clock.pending() && frame(world) === idle,
    "An identical parent render woke a sleeping world",
  );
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
  check(
    actions.join() === "Send Mail",
    "Label-only replacement lost a press or activated stale content",
  );
  await nextFrame();
  clock.turn(0);
  const focused = frame(world);
  other.focus();
  await Promise.resolve();
  clock.turn(0);
  check(
    frame(world).revision === focused.revision + 1,
    "Moving focus committed more than once",
  );

  world.impulse("send", point(0.5, 0.5), impulse(0.001, 0));
  clock.turn(25);
  const moving = part(world, "send");
  root.style.height = "0";
  layout.commit("controls");
  clock.turn(0);
  check(
    world.presentation.get().state === "stale",
    "A camera without area claimed a successful presentation",
  );
  root.style.height = "120px";
  world.retry();
  clock.turn(0);
  check(
    part(world, "send").velocity[0] === moving.velocity[0] &&
      moving.velocity[0] > 0,
    "Restoring a panel reset momentum",
  );
  let replayed = false;
  world.beforeFrame(() => {
    replayed = true;
  });
  button.style.textTransform = "uppercase";
  layout.commit("controls");
  check(
    world.presentation.get().state === "failed" &&
      !root.hasAttribute("data-motion-presented"),
    "Unsupported text transform was hidden",
  );
  let refused = false;
  try {
    world.beforeFrame(() => {
      replayed = true;
    });
  } catch (error) {
    refused = error instanceof caller.api.MotionError;
  }
  check(refused, "A failed layout accepted frame input");
  button.style.textTransform = "";
  layout.commit("controls");
  clock.turn(0);
  check(!replayed, "Frame input escaped from a rejected layout");
  check(
    part(world, "send").velocity[0] === moving.velocity[0],
    "A rejected drawing destroyed momentum",
  );
  unbind();
  button.remove();
  await Promise.resolve();
  clock.turn(0);
  check(
    part(world, "send").status === "retiring",
    "Removing a ref left a live button",
  );
  const revision = frame(world).revision;
  caller.runInAction(() => change("Inspect"));
  clock.turn(0);
  check(
    frame(world).revision === revision,
    "A removed control still observes actions",
  );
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
    return strip.draw(
      jobs.map((j) => ({ ...j, label: j.label.replace("\n", " ") })),
    );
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
    fit.lines.length === 1 &&
      fit.spansByKey.get("deploy")![0]!.row === 0 &&
      original.offsetTop > 0,
    "The 60-column intervention did not wrap only the panel",
  );
  clock.turn(50);
  strip.clock.turn(50);
  const moved = part(ui.world, "deploy");
  check(
    moved.centre[1] > panelStart.centre[1] &&
      part(strip.world, "deploy").centre[1] === stripStart.centre[1],
    "The wrong layout pulled the control down",
  );
  check(document.activeElement === original, "Refit replaced the focused node");
  await key("Enter");
  check(
    actions.join() === deploy.label,
    "Enter did not reach the original action",
  );
  panel.querySelector("button")!.focus();
  await key("Tab");
  check(
    document.activeElement === panel.querySelectorAll("button")[1],
    "Tab left the original host order",
  );
  original.hidden = true;
  ui.layout.commit("release");
  clock.turn(0);
  check(
    part(ui.world, "deploy").status === "clipped",
    "Clipping removed a member",
  );
  original.hidden = false;
  ui.layout.commit("release");
  clock.turn(0);
  check(
    part(ui.world, "deploy").velocity[1] === moved.velocity[1],
    "Clip/reveal reset motion",
  );
  await nextFrame();
  clock.turn(0);
  const before = part(ui.world, "deploy");
  // The newly inserted tests can cover the middle during this crossing.
  const grip = local(
    panel,
    (before.centre[0] + 0.4 * before.size[0]) * 1000,
    before.centre[1] * 1000,
  );
  await click(grip);
  check(
    actions.join(",") === [deploy.label, deploy.label].join(",") &&
      document.activeElement === original,
    "The press missed the moving Deploy button " +
      JSON.stringify({
        actions,
        before,
        state: ui.world.presentation.get().state,
      }),
  );
  actions.length = 0;
  clock.turn(0);
  await mouse({ type: "mousePressed", ...grip, button: "left", buttons: 1 });
  // Compare on a whole number of solver ticks. A refit between ticks
  // first finishes the elapsed fraction under the previous forces.
  ui.render([build, tests]);
  clock.turn(50);
  const falling = part(ui.world, "deploy");
  check(
    falling.status === "retiring" && falling.centre[1] > before.centre[1],
    "Removal kept the layout drive",
  );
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
  check(
    actions.length === 0,
    "A reclaimed body inherited a press " + JSON.stringify(actions),
  );
  ui.render([build, tests]);
  clock.turn(190);
  check(
    !frame(ui.world).pieces.some((p) => p.key === "deploy"),
    "Retirement ran on capped simulation time",
  );
  ui.render([build, tests, deploy]);
  clock.turn(0);
  check(
    part(ui.world, "deploy").velocity[1] === 0,
    "A late reentry inherited velocity",
  );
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
      canvasWidth === 1080 &&
        Math.abs(current.centre[1] - panelStart.centre[1]) < 1e-6,
      "DPR or CSS scaling changed the host coordinates " +
        JSON.stringify({ canvasWidth, current, dpr: devicePixelRatio }),
    );
    await click(centre(button));
    check(
      actions.at(-1) === deploy.label,
      "The resized control did not pick its own pixels",
    );
  } finally {
    await send("Emulation.clearDeviceMetricsOverride", {});
  }
  panel.style.removeProperty("transform");
  ui.render([deploy, tests, build]);
  clock.turn(40);
  check(
    part(ui.world, "deploy").velocity[0] < 0,
    "Reorder with unchanged sizes did not move its target",
  );
  button.appendChild(document.createElement("strong"));
  ui.layout.commit("release");
  check(
    ui.world.presentation.get().state === "failed" &&
      !panel.hasAttribute("data-motion-presented"),
    "Unsupported content hid the real button",
  );
  ui.dispose();
  strip.world.dispose();
  check(
    !clock.pending() && !panel.querySelector("canvas"),
    "React teardown left a display running",
  );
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
    document: Object.assign(new EventTarget(), {
      visibilityState: "hidden" as const,
    }),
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
    check(
      first && first[1].due === expected,
      "Wrong panel deadline " + JSON.stringify([expected, first]),
    );
    scheduled.delete(first[0]);
    now = expected;
    first[1].tick();
  }
  const world = motion(
    rich(root, commits, displayClock(hostClock)),
    device,
    (w) => w.use(follow("job")),
  );
  const validityWake = displayWake(
    hostClock,
    hostClock.performance.now,
    fitOnce,
  );
  const label = new RichText(" Awake ", {
    end: "",
    style: "#ffffff on #2244bb",
  });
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
  check(
    frame(world).pieces.length === 0 && draws === 1,
    "A hidden hold grew material or rendered twice",
  );
  turn(200);
  turn(208);
  check(
    frame(world).pieces.length === 1 &&
      Number(draws) === 2 &&
      fits === 2 &&
      !scheduled.size,
    "The host lost a hidden deadline or kept waking",
  );
  world.impulse("job", point(0.5, 0.5), impulse(0.001, 0));
  turn(216);
  turn(224);
  check(
    part(world, "job").velocity[0] > 0 && scheduled.size === 1,
    "The active panel lost its timer",
  );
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
      w.use(
        follow("job"),
        api.grab("job"),
        api.material("job", { density: 1, cuts: [0.7] }),
      ),
    );
    const cells: number[] = [];
    commits.set({
      state: "ready",
      revision: 1,
      selection: "edge",
      fit: FlexStrip.fit(
        [
          {
            key: "job" as const,
            content: new RichText("0123456789", {
              end: "",
              style: "#ffffff on #1546c6",
            }),
          },
        ],
        { maxWidth: 10, colorSystem: ColorDepth.TRUECOLOR },
      ),
      geometry: { originPx: [0, 0], cellPx: [cellWidth, 20] },
      action: (_, _row, column) => ({
        generation: 1,
        activate: () => void cells.push(column),
      }),
    });
    clock.turn(0);
    const edge = local(root, Math.fround(0.7 * 10 * cellWidth), 10);
    const rest = frame(world).pieces.map((p) => p.centre[1]);
    check(rest.length === 2, name + ": expected two pieces");

    // A click moves nothing, so the pull that follows meets the same face.
    const press = await hold(clock, edge);
    await press.release();
    check(
      cells.join() === "7",
      name + ": the right piece's press activated cell " + cells,
    );
    const pull = await hold(clock, edge);
    await pull.move(0, 8);
    await pull.move(0, 8);
    const pulled = frame(world).pieces.map((p) => p.centre[1]);
    await pull.release();
    check(
      pulled[1]! > rest[1]! && pulled[0] === rest[0],
      name + ": the grip held another piece " + pulled,
    );
    settle(clock, name + " after the pull");

    // Strike the right piece out of the way, then press the exposed edge.
    world.impulse("job", point(0.9, 0.5), impulse(0, 0.005));
    clock.turn(12);
    check(
      frame(world).pieces[1]!.centre[1] > 0.03,
      name + ": the right piece stayed in view",
    );
    cells.length = 0;
    const exposed = await hold(clock, edge);
    await exposed.release();
    check(
      cells.join() === "6",
      name + ": the left piece's exposed edge activated cell " + cells,
    );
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
    const world = motion(rich(root, commits, clock.clock), device, (w) =>
      w.use(api.hold("hook"), api.free("vane")),
    );
    let revision = 0;
    const draw = (width: number) =>
      commits.set({
        state: "ready",
        revision: ++revision,
        selection: "vane",
        fit: FlexStrip.fit(
          [
            {
              key: "hook" as const,
              content: new RichText("H", {
                end: "",
                style: "#ffffff on #c62333",
              }),
            },
            {
              key: "vane" as const,
              content: new RichText("VANE", {
                end: "",
                style: "#ffffff on #1546c6",
              }),
            },
          ],
          { maxWidth: 10, colorSystem: ColorDepth.TRUECOLOR },
        ),
        geometry: { originPx: [0, 0], cellPx: [width, 22] },
        action: () => ({ generation: 1, activate() {} }),
      });
    draw(cellWidth);
    clock.turn(0);
    const spring = world.use(
      api.spring(
        { key: "hook", at: point(0.5, 0.5) },
        { key: "vane", at: point(0.3, 0.3) },
        { stiffness: 10, damping: 0.05, length: 0.001 },
      ),
    );
    return { world, root, clock, draw, spring };
  }
  type Vane = ReturnType<typeof hung>;
  // A display turn admits at most 100 ms of simulation, so the time a fall
  // took is read from the frames. Over it, free fall from rest drops the
  // vane g t² / 2, and a spring that holds it lets it swing a small part.
  const fall = ({ world, clock }: Vane) => {
    const start = frame(world).simulatedSeconds,
      from = part(world, "vane").centre[1];
    for (let turn = 0; turn < 3; turn++) clock.turn(100);
    const seconds = frame(world).simulatedSeconds - start;
    return {
      seconds,
      drop: part(world, "vane").centre[1] - from,
      free: (9.81 * seconds ** 2) / 2,
    };
  };
  const close = (...vanes: Vane[]) =>
    vanes.forEach(({ world, root }) => (world.dispose(), root.remove()));
  for (const cellWidth of [13.75, 14, 14.25]) {
    const vane = hung(cellWidth);
    const { drop, free } = fall(vane);
    check(
      drop < free / 4,
      "A spring at (0.3, 0.3) on a " +
        4 * cellWidth +
        " px vane did not hold it (dropped " +
        drop +
        " of " +
        free +
        " m)",
    );
    close(vane);
  }
  // Two vanes move alike up to a 55 to 56 px resize, and one loses its
  // spring just before it. Over the same simulated time after, the loose one
  // falls freely, so the one still hanging has held its spring.
  const intact = hung(13.75),
    loose = hung(13.75);
  for (const vane of [intact, loose]) fall(vane);
  check(
    JSON.stringify(frame(intact.world).pieces) ===
      JSON.stringify(frame(loose.world).pieces),
    "The two vanes moved apart before the resize",
  );
  loose.spring();
  for (const vane of [intact, loose]) {
    vane.draw(14);
    vane.clock.turn(0);
  }
  const [held, fell] = [intact, loose].map(fall);
  check(
    held!.seconds === fell!.seconds &&
      frame(intact.world).simulatedSeconds ===
        frame(loose.world).simulatedSeconds,
    "The two vanes simulated different times",
  );
  check(
    fell!.drop > (3 * fell!.free) / 4,
    "The vane released before the resize did not fall free (dropped " +
      fell!.drop +
      " of " +
      fell!.free +
      " m)",
  );
  check(
    held!.drop < held!.free / 4,
    "Resizing the vane from 55 to 56 px released its spring (dropped " +
      held!.drop +
      " of " +
      held!.free +
      " m)",
  );
  close(intact, loose);
}

// [LAW:behavior-not-structure] Press a type die against the platen through a
// compliant pad. Interrupt the stroke by hand, then replay the addition of
// stock through impact in each layout.
async function combinedSystems(device: Device) {
  const bar = host(600, 120),
    panel = host(600, 168);
  panel.className = "release";
  const strip = row(device, bar);
  const panelClock = handClock(0);
  const ui = caller.panel(panel, device, panelClock.clock);

  for (const { name, world, clock, root, render } of [
    {
      name: "RichJS",
      world: strip.world,
      clock: strip.clock,
      root: bar,
      render: strip.draw,
    },
    {
      name: "React",
      world: ui.world,
      clock: panelClock,
      root: panel,
      render: ui.render,
    },
  ]) {
    const actions: string[] = [];
    const force = signal(0.032);
    const surface = { friction: 0.25, restitution: 0 };
    const end = (key: string, u = 0.5, v = 0.5) => ({ key, at: point(u, v) });
    const hasTouch = (pair: string) =>
      frame(world).touches!.some(
        (t) =>
          [t.a.key, t.b.key].sort().join(":") === pair && t.separation <= 2e-6,
      );
    const removeRules = world.use(
      api.observeTouches(),
      api.hold("guide", { speed: 0.3 }),
      api.rail(end("guide"), end("ram"), { axis: "x" }),
      api.rail(end("guide"), end("die"), { axis: "x" }),
      api.drive("ram", { x: force, y: 0 }),
      api.grab("ram"),
      api.material("pad", {
        density: 1,
        cuts: [],
        elastic: { depth: 0.005, modulus: 160000, drag: 32, maxStrain: 0.25 },
      }),
      api.weld(end("ram", 0.95, 0.5), end("pad", 0, 0.5)),
      api.weld(end("pad", 0.98, 0.5), end("die", 0.05, 0.5)),
      api.spring(end("ram", 0.8, 0.5), end("die", 0.2, 0.5), {
        stiffness: 1.8,
        damping: 0.16,
        length: 0.06,
      }),
      api.damper(end("ram", 0.5, 0.5), end("die", 0.5, 0.5), {
        damping: 0.14,
      }),
      api.free("die"),
      api.solid("die", surface),
      api.initial("platen", { offset: [0.035, 0] }),
      api.hold("platen", { speed: 0.3 }),
      api.solid("platen", surface),
    );
    const jobs = (ramLabel: string, platenLabel = "Base") => [
      job("guide", "Track", actions),
      job("ram", ramLabel, actions),
      job("pad", "Foam", actions),
      job("die", "Type  A", actions),
      job("platen", platenLabel, actions),
    ];
    render(jobs("Press 1"));
    await nextFrame();
    await nextFrame();
    clock.turn(0);
    check(
      !hasTouch("die:platen"),
      name + " reported die contact across the initial 35 mm gap",
    );

    const gap = () =>
      part(world, "die").centre[0] - part(world, "ram").centre[0];
    const startX = part(world, "ram").centre[0];
    const relaxed = gap();
    clock.turn(48);
    const deformed = frame(world).deformations.find((d) => d.key === "pad");
    check(
      part(world, "ram").centre[0] > startX + 0.002 &&
        gap() < relaxed &&
        frame(world).driveWork > 0 &&
        Boolean(deformed && deformed.strain > 0 && deformed.energy > 0),
      name + " did not compress the cushion behind the die",
    );

    // Refit the ram under pressure. Its new lettering must stay clickable.
    render(jobs("Punch 02"));
    await nextFrame();
    clock.turn(24);
    const ramMid = part(world, "ram").centre;
    check(
      pixel(root, ramMid[0] * 1000, ramMid[1] * 1000)[3]! > 200,
      name + " lost painted ink on the refitted punch",
    );
    await click(local(root, ramMid[0] * 1000, ramMid[1] * 1000));
    clock.turn(0);
    check(
      actions.at(-1) === "Punch 02",
      name + " lost live action after refit under drive: " + actions,
    );

    // Interrupt with a pointer grip blocking the ram against the drive,
    // then release toward the platen and capture a mid-motion checkpoint.
    const gripStart = part(world, "ram").centre;
    const hand = await hold(
      clock,
      local(root, gripStart[0] * 1000, gripStart[1] * 1000),
    );
    await hand.move(-28, 0);
    clock.turn(24);
    const pulledX = part(world, "ram").centre[0];
    check(pulledX < gripStart[0], name + " grip did not interrupt the ram");
    await hand.release();
    clock.turn(12);
    const saved = world.checkpoint();

    function advanceWithTransfer() {
      world.commit(
        api.transfer("die", { add: { from: "hopper", mass: 0.0006 } }),
      );
      let struckPlaten = false;
      let supplied = 0;
      for (let step = 0; step < 14; step++) {
        clock.turn(50);
        const current = frame(world);
        for (const ex of current.exchanges)
          if (ex.key === "die" && ex.incoming?.source === "hopper")
            supplied += ex.incoming.mass;
        if (
          current.contacts.some(
            (c) =>
              c.normalImpulse > 0 &&
              [c.a.key, c.b.key].sort().join(":") === "die:platen",
          )
        )
          struckPlaten = true;
      }
      return {
        supplied,
        struckPlaten,
        touchingPlaten: hasTouch("die:platen"),
        pieces: JSON.stringify(frame(world).pieces),
        deformations: JSON.stringify(frame(world).deformations),
        touches: JSON.stringify(frame(world).touches),
        simulated: frame(world).simulatedSeconds,
      };
    }

    const firstRun = advanceWithTransfer();
    check(
      firstRun.struckPlaten &&
        firstRun.touchingPlaten &&
        Math.abs(firstRun.supplied - 0.0006) < 1e-9,
      name +
        " missed contact, touch, or transfer after grip release " +
        JSON.stringify(firstRun),
    );

    // The die still touches the platen after the last impulse. Clicking the
    // ram leaves it asleep until a change of force starts the return stroke.
    for (let i = 0; i < 80 && clock.pending(); i++) clock.turn(80);
    check(!clock.pending(), name + " press did not settle to rest");
    world.retry();
    clock.turn(0);
    check(
      !clock.pending() &&
        frame(world).contacts.length === 0 &&
        hasTouch("die:platen"),
      name + " lost sustained resting touch after solver impulses ceased",
    );
    const resting = part(world, "ram").centre;
    await click(local(root, resting[0] * 1000, resting[1] * 1000));
    check(
      actions.at(-1) === "Punch 02" && !clock.pending(),
      name + " resting click failed or woke idle world",
    );
    force.set(-0.024);
    check(
      clock.pending() === 1,
      name + " retuning drive force did not wake the ram",
    );
    clock.turn(36);
    check(part(world, "ram").velocity[0] < 0, name + " ram did not reverse");

    // Update live ink (same geometry) and return force to the saved reading,
    // then restore mid-motion and verify subsequent transfer, deformation, contact, touch, and live action.
    const actionsBeforeRestore = actions.length;
    render(jobs("Punch 03"));
    await nextFrame();
    clock.turn(0);
    force.set(0.032);
    world.restore(saved);
    saved.dispose();
    const replayed = advanceWithTransfer();
    check(
      replayed.struckPlaten &&
        replayed.touchingPlaten &&
        replayed.supplied === firstRun.supplied &&
        replayed.simulated === firstRun.simulated &&
        replayed.pieces === firstRun.pieces &&
        replayed.deformations === firstRun.deformations &&
        replayed.touches === firstRun.touches,
      name +
        " mid-motion restore diverged across subsequent transfer, deformation, and contact",
    );
    const restoredRam = part(world, "ram").centre;
    await click(local(root, restoredRam[0] * 1000, restoredRam[1] * 1000));
    clock.turn(0);
    check(
      actions.length === actionsBeforeRestore + 1 &&
        actions.at(-1) === "Punch 03",
      name +
        " post-restore click replayed history or missed current ink action: " +
        actions,
    );
    removeRules();
  }

  ui.dispose();
  strip.world.dispose();
  panel.remove();
  bar.remove();
}

async function thermalRow(device: Device) {
  const bar = host(600, 120),
    panel = host(600, 168);
  panel.className = "release";
  const strip = row(device, bar);
  const panelClock = handClock(0);
  const ui = caller.panel(panel, device, panelClock.clock);

  for (const { name, world, clock, root, render } of [
    {
      name: "RichJS",
      world: strip.world,
      clock: strip.clock,
      root: bar,
      render: strip.draw,
    },
    {
      name: "React",
      world: ui.world,
      clock: panelClock,
      root: panel,
      render: ui.render,
    },
  ]) {
    const actions: string[] = [];
    const { ambient, sparks } = caller.heatRow(world);
    render([job("heater", "Heater", actions), job("plate", "Plate", actions)]);
    await nextFrame();
    await nextFrame();
    clock.turn(0);

    const heaterPiece = part(world, "heater");
    const platePiece = part(world, "plate");
    world.commit(
      api.deposit(sparks, [
        { at: heaterPiece.centre, kelvin: 920 },
        { at: platePiece.centre, kelvin: 880 },
      ]),
    );
    clock.turn(60);

    const mid = frame(world);
    const heaterMid = mid.thermal.bodies.find((b) => b.key === "heater")!;
    const plateMid = mid.thermal.bodies.find((b) => b.key === "plate")!;
    const sparkBatch = api.samples(mid, sparks);
    check(
      heaterMid.kelvin < 620 &&
        heaterMid.kelvin > 300 &&
        plateMid.kelvin === 300 &&
        sparkBatch.count === 2 &&
        sparkBatch.kelvin[0]! < 920 &&
        sparkBatch.kelvin[1]! < 880 &&
        sparkBatch.kelvin.every((k) => k > 300) &&
        mid.thermal.emittedJoules > 0 &&
        mid.thermal.environmentJoules < 0,
      name + " did not cool the heater and sparks independently of the plate",
    );

    // Current ink remains clickable while stationary thermal cooling runs.
    await click(
      local(root, heaterPiece.centre[0] * 1000, heaterPiece.centre[1] * 1000),
    );
    clock.turn(0);
    check(
      actions.at(-1) === "Heater",
      name + " lost click action during thermal cooling",
    );

    // Capture a mid-cooling checkpoint, cool further, then verify restore reproduces continuation.
    const saved = world.checkpoint();
    for (let i = 0; i < 6; i++) clock.turn(80);
    const progressedBodies = JSON.stringify(frame(world).thermal.bodies);
    const progressedSparks = JSON.stringify(
      api.samples(frame(world), sparks).kelvin,
    );
    clock.turn(80);
    world.restore(saved);
    saved.dispose();
    for (let i = 0; i < 6; i++) clock.turn(80);
    check(
      JSON.stringify(frame(world).thermal.bodies) === progressedBodies &&
        JSON.stringify(api.samples(frame(world), sparks).kelvin) ===
          progressedSparks,
      name + " mid-cooling checkpoint restore diverged in thermal history",
    );

    // Settle all the way to ambient equilibrium without overshoot; frame loop must stop.
    for (let i = 0; i < 220 && clock.pending(); i++) clock.turn(90);
    check(
      !clock.pending(),
      name + " thermal cooling did not settle to idle equilibrium",
    );
    const settled = frame(world);
    check(
      settled.thermal.bodies.every((b) => b.kelvin === 300) &&
        api.samples(settled, sparks).kelvin.every((t) => t === 300),
      name + " settled temperatures missed 300 K ambient equilibrium",
    );

    // Retuning ambient temperature via live Reading wakes idle thermal controls.
    ambient.set(340);
    check(
      clock.pending() === 1,
      name + " changing ambient kelvin did not wake idle thermal world",
    );
    clock.turn(60);
    check(
      frame(world).thermal.bodies.every(
        (b) => b.kelvin > 300 && b.kelvin <= 340,
      ),
      name +
        " woken thermal controls did not warm toward new ambient without overshoot",
    );
  }

  ui.dispose();
  strip.world.dispose();
  panel.remove();
  bar.remove();
}

async function fracturedRow(device: Device) {
  const bar = host(600, 140),
    panel = host(600, 168);
  panel.className = "release";
  const stripClock = handClock(0);
  const stripCommits = signal<RichCommit<string>>({ state: "pending" });
  const stripWorld = motion(
    rich(bar, stripCommits, stripClock.clock),
    device,
    () => {},
  );
  let stripRevision = 0;
  function renderStrip(
    wallLabel: string,
    beamLabel: string,
    beamBg: string,
    raised: boolean,
    actions: string[],
  ) {
    const top = [
      {
        key: "wall",
        content: new RichText(wallLabel, {
          style: "bold #ffffff on #35415e",
          end: "",
        }),
      },
      {
        key: "beam",
        content: new RichText(beamLabel, {
          style: `bold #fff1b8 on ${beamBg}`,
          end: "",
        }),
      },
    ];
    const floor = [
      {
        key: "floor",
        content: new RichText("Anvil Catch Floor     ", {
          style: "bold #ffffff on #2a5d4f",
          end: "",
        }),
      },
    ];
    const fit = FlexStrip.fitRows(raised ? [top, floor] : [top, [], floor], {
      colorSystem: ColorDepth.TRUECOLOR,
      separator: SEPARATOR_STYLES.powerline,
    });
    stripCommits.set({
      state: "ready",
      revision: ++stripRevision,
      selection: "fracture-row",
      fit,
      terminal: caller.DEFAULT_TERMINAL_THEME,
      geometry: { cellPx: [10, 24], originPx: [20, 16] },
      action: (k) => ({
        generation: 1,
        activate: () => actions.push(`${k}:${beamLabel}`),
      }),
    });
  }

  const panelClock = handClock(0);
  const ui = caller.panel(panel, device, panelClock.clock);

  for (const entry of [
    {
      name: "RichJS",
      world: stripWorld,
      clock: stripClock,
      root: bar,
      draw(
        beamLabel: string,
        beamBg: string,
        raised: boolean,
        actions: string[],
      ) {
        renderStrip("Pin", beamLabel, beamBg, raised, actions);
      },
    },
    {
      name: "React",
      world: ui.world,
      clock: panelClock,
      root: panel,
      draw(
        beamLabel: string,
        _beamBg: string,
        raised: boolean,
        actions: string[],
      ) {
        const jobs = panel.querySelector<HTMLElement>(":scope > div")!;
        jobs.style.rowGap = raised ? "0" : "40px";
        ui.render([
          { id: "wall", label: "Pin", run: () => actions.push("wall") },
          {
            id: "beam",
            label: beamLabel,
            run: () => actions.push(`beam:${beamLabel}`),
          },
          {
            id: "floor",
            label: "                  Anvil Catch Floor               ",
            run: () => actions.push("floor"),
          },
        ]);
      },
    },
  ]) {
    const { name, world, clock, root, draw } = entry;
    const actions: string[] = [];
    const { strength } = caller.ruptureSupport(world);
    // Start above threshold so sub-threshold strike flexes intact and remains clickable.
    strength.set(320_000);
    draw("Hot Span  ", "#b83228", false, actions);
    await nextFrame();
    await nextFrame();
    clock.turn(0);

    const history = world.record({ limit: 4 });
    world.commit(api.strike("beam", point(0.5, 0.5), impulse(0, 0.002)));
    clock.turn(16);
    const intactFrame = frame(world);
    check(
      intactFrame.fractures.length === 0 &&
        intactFrame.pieces.filter((p) => p.key === "beam").length === 1,
      name + " ruptured prematurely above strength threshold",
    );
    const beamPose = part(world, "beam");
    await click(
      local(root, beamPose.centre[0] * 1000, beamPose.centre[1] * 1000),
    );
    clock.turn(0);
    check(
      actions.at(-1) === "beam:Hot Span  ",
      name + " intact elastic support lost click action",
    );

    // Lower strength and deliver rupture strike under recorded commit so Undo can rewind it.
    strength.set(24_000);
    clock.turn(0);
    const preStrikeKelvin = frame(world).thermal.bodies.find(
      (b) => b.key === "beam",
    )!.kelvin;
    const strike = api.strike("beam", point(0.55, 0.5), impulse(0, 0.048));
    const initial = world.checkpoint();
    const rehearsal = initial.fork();
    initial.dispose();
    rehearsal.commit(strike);
    const prepared = rehearsal.advance(0);
    rehearsal.dispose();
    check(
      prepared.fractures.length > 0 && frame(world).fractures.length === 0,
      name + " forked strike affected the live beam",
    );
    world.commit(strike);
    clock.turn(0);
    const splitInstant = frame(world);
    check(
      splitInstant.fractures[0]?.crackLength ===
        prepared.fractures[0]!.crackLength,
      name + " changed the cut between the fork and the same live input",
    );
    check(
      splitInstant.thermal.bodies.some(
        (b) => b.key === "beam" && b.kelvin > preStrikeKelvin,
      ),
      name + " fracture dissipation did not heat severed pieces at rupture",
    );
    clock.turn(36);

    const brokenFrame = frame(world);
    const hitFloor = () =>
      frame(world).contacts.some(
        ({ a, b }) =>
          (a.key === "floor" && b.key === "beam") ||
          (a.key === "beam" && b.key === "floor"),
      );
    let landed = hitFloor();
    const detached = brokenFrame.pieces.filter(
      (p) => p.key === "beam" && p.status === "detached",
    );
    const hotBodies = brokenFrame.thermal.bodies.filter(
      (b) => b.key === "beam" && b.status === "detached",
    );
    check(
      detached.length >= 25 &&
        hotBodies.length === detached.length &&
        hotBodies.every((b) => b.kelvin > 300) &&
        hotBodies.some((b) => b.kelvin > 520),
      name +
        " did not shatter into dozens of hot detached pieces: " +
        detached.length,
    );

    // Change live label & ink color AFTER rupture and raise floor:
    // detached fragments must keep rendering frozen retiring ink and ignore clicks.
    const actionsBeforeChipClick = actions.length;
    draw("New Green ", "#1b8a4b", true, actions);
    await nextFrame();
    clock.turn(24);
    landed ||= hitFloor();

    if (name === "RichJS") {
      // Sample pixel on a detached chip: retiring ink is warm red (#b83228, R > G),
      // never overwritten by the new green (#1b8a4b, G > R).
      const sampleChip = frame(world)
        .pieces.filter((p) => p.key === "beam" && p.status === "detached")
        .sort((a, b) => b.mass - a.mass)[0]!;
      const rgba = pixel(
        root,
        sampleChip.centre[0] * 1000,
        sampleChip.centre[1] * 1000,
      );
      check(
        rgba[3]! > 0 && rgba[0]! > rgba[1]!,
        "RichJS detached fragment lost frozen retiring ink after refit: " +
          Array.from(rgba),
      );
    }

    const chipToClick = frame(world)
      .pieces.filter((p) => p.key === "beam" && p.status === "detached")
      .sort((a, b) => b.mass - a.mass)[0]!;
    await click(
      local(root, chipToClick.centre[0] * 1000, chipToClick.centre[1] * 1000),
    );
    clock.turn(0);
    check(
      actions.length === actionsBeforeChipClick,
      name + " loose detached fragment triggered control click action",
    );

    // Impacts can deposit mechanical energy. The fragments also keep
    // cooling in air after the original control has been relabeled.
    for (let step = 0; step < 8; step++) {
      clock.turn(30);
      landed ||= hitFloor();
    }
    check(landed, name + " detached fragments missed the floor");
    check(
      frame(world).thermal.emittedJoules > 0,
      name + " debris stopped radiating after the refit",
    );

    // Restore matching layout geometry and Undo the rupture strike back to intact clickable support.
    draw("Hot Span  ", "#b83228", false, actions);
    await nextFrame();
    clock.turn(0);
    history.undo();
    clock.turn(0);
    const rewound = frame(world);
    check(
      rewound.pieces.filter((p) => p.key === "beam").length === 1 &&
        rewound.pieces.find((p) => p.key === "beam")!.status === "fitted",
      name + " Undo did not rewind shattered fragments back to intact support",
    );
    // Reuse the cut after rollback, now as input to a later frame.
    const runs: string[] = [];
    const release = world.suspend();
    world.beforeFrame(() => {
      runs.push("strike");
      world.commit(strike);
      world.beforeFrame(() => runs.push("following"));
    });
    const cancel = world.beforeFrame(() => runs.push("cancelled"));
    cancel();
    clock.turn(16);
    check(!runs.length, name + " sampled input while suspended");
    release();
    clock.turn(1000 / 120);
    const first = frame(world);
    check(
      runs.join() === "strike" &&
        first.fractures.length > 0 &&
        first.fractures.every(
          (f) => Math.abs(f.time - first.simulatedSeconds) < 1e-9,
        ),
      name + " advanced past the impact before its first presentation",
    );
    clock.turn(1000 / 120);
    check(
      runs.join() === "strike,following",
      name + " repeated or lost frame input",
    );
    history.dispose();
  }

  ui.dispose();
  stripWorld.dispose();
  panel.remove();
  bar.remove();
}

async function slowHandoff(device: Device) {
  const root = host(720, 230);
  const { world, clock, draw } = row(device, root, {
    originPx: [96, 54],
    cellPx: [15, 32],
  });
  const actions: string[] = [];
  const jobs = (...labels: string[]) =>
    labels.map((label, i) => job("s" + i, " " + label + " ", actions));
  world.use(
    api.chain(
      api.shatter({ speed: 0.045 }),
      "firstOpening",
      api.assemble({ offset: [-0.024, 0.094] }),
    ),
  );
  const events: string[] = [];
  const stop = world.milestones.listen((e) => events.push(e.kind));
  const arrow = SEPARATOR_STYLES.powerline;
  draw(
    jobs("Prepare 41", "Build client", "7 tests passed", "Deploy now"),
    arrow,
    undefined,
    "first",
    31,
  );
  draw(
    jobs("OK 41", "Package release", "Publish to staging"),
    arrow,
    undefined,
    "second",
    26,
  );
  for (let i = 0; i < 40 && clock.pending(); i++) clock.turn(100);
  check(
    events.join() === "retirement,firstOpening,lastBreak,cold",
    "An arrested group swallowed the next strike: " + events,
  );
  check(!clock.pending(), "Offstage debris kept requesting frames");
  const final = frame(world);
  check(
    final.pieces.filter((p) => p.status === "fitted").length === 3,
    "A destination is missing",
  );
  await click(local(root, 175, 102));
  check(
    actions.join() === " Package release ",
    "The obstructed label did not become usable",
  );
  stop();
  world.dispose();
  root.remove();
}

async function handoff(device: Device) {
  const root = host(),
    mirror = host();
  const { world, clock, draw } = row(device, root);
  const camera = world.view(mirror);
  const switches = caller.switchDrawings(world);
  const actions: string[] = [];
  const events: import("../../packages/motion/src/index").Milestone[] = [];
  const stop = world.milestones.listen((e) => events.push(e));
  const arrow = SEPARATOR_STYLES.powerline;
  const from = [" Prepare ", " Build 42 ", " Deploy ", " Checks 7 "].map(
    (name, i) => job("s" + i, name, actions),
  );
  const to = (current: string) => [
    job("s0", current, actions),
    job("package", " Package ", actions),
    job("publish", " Publish now ", actions),
  ];
  const old = draw(from, arrow, undefined, "old", 24);
  check(
    old.lines.length === 2 && frame(world).pieces.length === 4,
    "Missing instant two-row fit",
  );
  const held = await hold(clock, local(root, 21, 12));
  draw(to(" New "), arrow, undefined, "new", 24);
  const start = frame(world);
  check(
    new Set(start.fractures.map((f) => f.key)).size === 2,
    "Both row heads must fracture",
  );
  check(
    frame(camera).sample === start.sample && events.length === 1,
    "Cameras repeated a departure",
  );
  await held.release();
  const saved = world.checkpoint();
  const draft = saved.fork();
  const predicted = draft.advance(0.05);
  draft.dispose();
  saved.dispose();
  let rejected = false;
  try {
    world.commit(
      api.afterAssembly(api.shatter()),
      api.strike("missing", point(0.5, 0.5), impulse(0, 0.01)),
    );
  } catch (error) {
    rejected = error instanceof api.MotionError;
  }
  check(rejected, "Invalid queued exit transaction succeeded");
  clock.turn(50);
  check(
    frame(world).fractures.length === predicted.fractures.length,
    "A fork lost the two fronts",
  );
  draw(to(" Live "), arrow, undefined, "new", 21);
  settle(clock, "two-row switch");
  check(
    frame(world).pieces.length === 3 &&
      frame(world).pieces.every((p) => p.status === "fitted"),
    "Refit did not seat all three controls",
  );
  check(!actions.length, "Old press activated a reused key");
  await click(local(root, 24, 12));
  check(actions.join() === " Live ", "Wrong current action after handoff");
  check(
    events.filter((e) => e.kind === "cold").length === 1,
    "Departure did not cool exactly once",
  );
  draw(to(" Live "), arrow, undefined, null);
  check(
    frame(world).pieces.length > 0 &&
      root.hasAttribute("data-motion-presented"),
    "Null hid departing ink",
  );
  settle(clock, "outgoing-only frame");
  check(
    !frame(world).pieces.length && !root.hasAttribute("data-motion-presented"),
    "Null exit failed to clear",
  );
  events.length = 0;
  const badge = (reading: string) =>
    draw([job("badge", reading, actions)], undefined, undefined, "notice");
  badge("1,204");
  switches.retireWhenSeated();
  clock.turn(70);
  badge("2,944");
  check(!events.length, "Exit started before seating");
  const changeInk = world.milestones.listen((e) => {
    if (e.kind === "retirement") badge("3,379");
  });
  for (let i = 0; i < 10 && !events.length; i++) clock.turn(30);
  changeInk();
  check(events[0]?.kind === "retirement", "Seated badge never retired");
  check(
    events[1]?.kind === "lastBreak",
    "Synchronous refit swallowed the break",
  );
  const ink = () => root.querySelector("canvas")!.toDataURL();
  const frozen = ink();
  badge("4,000");
  check(ink() === frozen, "An edit changed departing ink");
  await click(local(root, 20, 12));
  check(actions.length === 1, "Departing badge took input");
  settle(clock, "badge cooling");
  check(
    events.some(
      (e) => e.kind === "cold" && e.departure === events[0]!.departure,
    ),
    "Missing badge completion",
  );
  draw(
    [job("badge", "Issue 8", actions), job("review", "Review", actions)],
    arrow,
    undefined,
    "pair",
  );
  settle(clock, "badge pair");
  await click(local(root, 22, 12));
  check(actions.at(-1) === "Issue 8", "The final badge missed its action");
  stop();
  switches.dispose();
  camera.dispose();
  world.dispose();
  root.remove();
  mirror.remove();
}

async function assembly(device: Device) {
  const root = host(600, 168);
  root.className = "release";
  const clock = handClock(0);
  const panel = caller.panel(root, device, clock.clock);
  const { world } = panel;
  const actions: string[] = [];
  world.use(
    api.solid("empty", { friction: 0, restitution: 0 }),
    api.gather("empty", { supply: "recover" }),
  );
  panel.render([job("empty", "Absent", actions)]);
  await nextFrame();
  clock.turn(0);
  check(
    root.hasAttribute("data-motion-presented") && pixel(root, 10, 15)[3] === 0,
    "Empty support revealed native ink",
  );
  await click(local(root, 10, 15));
  check(!actions.length, "A missing patch answered a click");

  const drive = caller.badge(world, "badge");
  panel.render([job("badge", "Build 41", actions)]);
  await nextFrame();
  clock.turn(0);
  const first = frame(world);
  check(
    first.exchanges.length === 2 &&
      first.pieces.every((p) => p.status === "detached"),
    "Expected two supplied cuts",
  );
  check(
    pixel(root, 8, 76)[3] === 255 && pixel(root, 8, 20)[3] === 0,
    "Badge missed its supply offset",
  );
  await click(local(root, 8, 76));
  check(!actions.length, "In-flight badge answered a click");
  clock.turn(50);
  const arrival = world.checkpoint();
  const control = arrival.fork();
  let rejected = false;
  try {
    world.commit(
      api.replace(drive),
      api.strike("missing", point(0.5, 0.5), impulse(0, 0.01)),
    );
  } catch (error) {
    rejected = error instanceof api.MotionError;
  }
  check(rejected, "Bad assembly edit succeeded");
  const expected = control.advance(0.05);
  control.dispose();
  arrival.dispose();
  panel.render([job("badge", "Build 42", actions)]);
  await nextFrame();
  clock.turn(50);
  check(
    JSON.stringify(frame(world).pieces) === JSON.stringify(expected.pieces),
    "New ink or refused edit changed flight",
  );
  settle(clock, "badge assembly");
  check(
    frame(world).pieces.every((p) => p.status === "fitted") &&
      pixel(root, 8, 20)[3] === 255,
    "Badge failed to seat",
  );
  await click(local(root, 8, 20));
  check(
    actions.join() === "Build 42",
    "Seated badge missed the current action",
  );
  panel.dispose();
  root.remove();

  const bar = host();
  const strip = row(device, bar);
  const keys = ["source", "tests-run", "release"];
  for (const k of keys) caller.badge(strip.world, k);
  const jobs = (n: number) => keys.map((k) => job(k, k + " " + n, actions));
  strip.draw(jobs(1));
  strip.clock.turn(50);
  strip.draw(jobs(2));
  settle(strip.clock, "statusline assembly");
  const result = frame(strip.world);
  check(
    result.pieces.length === 6 &&
      result.pieces.every((p) => p.status === "fitted"),
    "Incomplete strip assembly",
  );
  for (const k of keys) {
    const [x, y] = part(strip.world, k).centre;
    await click(local(bar, x * 1000, y * 1000));
    check(actions.at(-1) === k + " 2", "Wrong action on seated " + k);
  }
  strip.world.dispose();

  const broken = row(device, bar);
  for (const k of keys)
    broken.world.use(
      api.free(k),
      api.solid(k, {
        friction: 0.25,
        restitution: 0.1,
        fragmentContacts: "scene",
      }),
      api.thermal(k, { specificHeat: 220, kelvin: 500 }),
      api.material(k, {
        density: 2,
        cuts: [],
        elastic: { depth: 0.008, modulus: 40000, drag: 0, maxStrain: 0.15 },
        fracture: { strength: 28000, toughness: 0.45 },
      }),
    );
  broken.draw(jobs(3));
  for (const k of keys)
    broken.world.impulse(k, point(0.5, 0.5), impulse(0, 0.052));
  broken.clock.turn(25);
  const debris = frame(broken.world).pieces;
  check(
    debris.length > 90 && debris.every((p) => p.status === "detached"),
    "Expected moving fracture debris across the strip",
  );
  broken.world.use(...keys.map((k) => api.gather(k, { supply: "recover" })));
  broken.clock.turn(75);
  broken.draw(jobs(4));
  settle(broken.clock, "hot strip recovery");
  const recovered = frame(broken.world);
  check(
    recovered.pieces.length === debris.length &&
      recovered.pieces.every((p) => p.status === "fitted"),
    "Unseated strip chips: " +
      recovered.pieces.filter((p) => p.status !== "fitted").length,
  );
  for (const k of keys) {
    const [x, y] = part(broken.world, k).centre;
    await click(local(bar, x * 1000, y * 1000));
    check(actions.at(-1) === k + " 4", "Recovered the wrong action on " + k);
  }
  broken.world.dispose();
  bar.remove();
}

export function airborne(device: Device) {
  {
    const root = host(),
      other = host(900, 180);
    const { world, clock, draw } = row(device, root);
    const flight = {
      radius: 0.002,
      extent: [0.6, 0.12] as const,
      color: 0x00ff00,
    };
    const jets = [72, 360].map((n) =>
      api.population({ mass: n * 1e-8, area: 0.00001, flight }),
    );
    world.use(...jets, api.wind({ x: 0.5, y: 0 }));
    draw([job("build", "launch")]);
    const zoom = world.view(other, 1.5);
    for (const [i, n] of [72, 360].entries())
      world.emit(
        jets[i]!,
        Array.from({ length: n }, (_, j) => ({
          at: [
            0.15 + (j % 60) * 0.006,
            0.05 + Math.floor(j / 60) * 0.006,
          ] as const,
        })),
      );
    clock.turn(9);
    check(
      frame(world)
        .particles.map((b) => b.angles.length)
        .join() === "72,360" &&
        frame(world).particles === frame(zoom).particles,
      "Launch counts or shared history changed",
    );
    check(
      pixel(root, 150, 50)[1]! > 180 && pixel(other, 225, 75)[1]! > 180,
      "Particle ink missing in scaled view",
    );
    world.use(
      api.air({ columns: 30, rows: 6, spacing: 0.02 }),
      api.fan({ at: [0.15, 0.05], x: 0.012, y: 0 }),
    );
    clock.turn(20);
    const flow = frame(world).air!;
    check(
      flow === frame(zoom).air && flow.steps > 0 && flow.particleX > 0,
      "Cameras must share coupled particle flow",
    );
    zoom.zoom(1);
    check(frame(zoom).air === flow, "Zoom advanced the field");
    world.dispose();
    root.remove();
    other.remove();
  }
  {
    const root = host(480, 240);
    const { world, clock, draw } = row(device, root);
    const flight = { radius: 0.002, extent: [0.48, 0.24] as const };
    const source = api.population({
      mass: 0.00001,
      area: 0.001,
      flight: { ...flight, color: 0xff0000 },
    });
    const tracer = api.population({
      mass: 1e-7,
      area: 0.0001,
      flight: { ...flight, color: 0x00ff00 },
    });
    world.use(
      source,
      tracer,
      api.air({ columns: 24, rows: 12, spacing: 0.02 }),
    );
    draw([job("build", "jet")]);
    for (const [p, x, v] of [
      [source, 0.12, 2],
      [tracer, 0.2, 0],
    ] as const)
      world.emit(
        p,
        Array.from({ length: 36 }, (_, i) => ({
          at: [x, 0.06 + 0.002 * i] as const,
          velocity: [v, 0] as const,
        })),
      );
    for (let i = 0; i < 12; i++) clock.turn(1000 / 120);
    const positions = frame(world).particles[1]!.positions;
    const x = positions[0]! * 1000,
      y = positions[1]! * 1000;
    check(
      x > 201 && pixel(root, x, y)[1]! > 180,
      "The second swarm did not visibly deflect",
    );
    world.dispose();
    root.remove();
  }
}
export async function layouts(device: Device) {
  airborne(device);
  await assembly(device);
  await handoff(device);
  await slowHandoff(device);
  solidVane(device);
  await cutEdge(device);
  hiddenDeadline(device);
  await joined(device);
  await membership(device);
  await rowEdge(device);
  await grips(device);
  await failedGripEdit(device);
  await resizeBeforePull(device);
  await packedRow(device);
  await combinedSystems(device);
  await thermalRow(device);
  await fracturedRow(device);
  recordedCollision(device);
  await checkpointCollision(device);
  connectionHistory(device);
  rollbackSettings(device);
  await bindingChanges(device);
  await reflow(device);
}
