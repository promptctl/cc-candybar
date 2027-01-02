import { illumination } from "./motion-light";
import { animatedInk } from "./motion-ink";
import { cutCells } from "./motion-cells";
import { behaviors } from "./motion-inputs";
import { frame, hold, layouts, settle } from "./motion-layout";
import { centre, click, drag, handClock, key, land, mouse, until } from "./runner";
import type { Device, Report, RichCommit, World } from "../../packages/motion/src/index";

// app.js is the test application bundled by the external consumer.
declare const caller: Pick<typeof import("@promptctl/rich-js"), "FlexStrip" | "RichText" | "ColorDepth" | "SEPARATOR_STYLES"> & {
  api: typeof import("../../packages/motion/src/index");
  graphics(): Promise<Device>;
  mount(root: HTMLElement, button: HTMLButtonElement, device: Device): {
    world: World<"job">; update(label: string, x: number, generation: number): void; dispose(): void;
  };
};

const { api, FlexStrip, RichText, ColorDepth } = caller;
const { signal, rich, motion, follow, material, point, impulse } = api;
type Job = RichCommit<"job">;

function check(condition: unknown, message: string): asserts condition {
  if (!condition) throw Error(message);
}
function refuses(run: () => unknown) {
  try { run(); } catch (error) {
    if (error instanceof api.MotionError) return;
    throw error;
  }
  throw Error("Expected MotionError");
}

async function ordinaryButton(root: HTMLElement, button: HTMLButtonElement) {
  const actions: string[] = [];
  button.onclick = () => actions.push(button.textContent!);
  const device = await caller.graphics();
  const job = caller.mount(root, button, device);
  await until("the installed example's first paint", () => job.world.presentation.get().state !== "pending");
  frame(job.world);
  await click({ x: 40, y: 46 });
  job.update("Build 42", 96, 1);
  button.focus();
  await key("Enter");
  check(actions.join(",") === "Build,Build 42", "The real control lost its pointer or keyboard action " + actions);
  job.dispose();
  device.dispose();
  check(!root.querySelector("canvas") && !root.hasAttribute("data-motion-presented"), "The button did not regain its surface");
}

function reading(revision: number, activate: () => void, options: {
  generation?: number; x?: number; size?: number; next?: boolean; selection?: string; opaqueRight?: boolean;
} = {}): Job {
  const { generation = 1, x = 80, size = 16, next, selection = "jobs", opaqueRight } = options;
  const content = new RichText(next ? " 本 " : " 田 ", {
    end: "", style: next ? "#20ff40 on #101826" : "#ff4020 on #101826",
  });
  const fit = FlexStrip.fit([{ key: "job" as const, content }], { maxWidth: 40, colorSystem: ColorDepth.TRUECOLOR });
  return {
    state: "ready", fit, selection, revision,
    geometry: { originPx: [x, 32], cellPx: [size, 32] },
    action: (_, row, col) => {
      check(row === 0 && col >= 0 && col < 4, "Action was not resolved at fitted cells");
      return opaqueRight && col >= 2 ? null : { generation, activate };
    },
  };
}

function setup(root: HTMLElement, device: Device) {
  const clock = handClock(0);
  const commits = signal<Job>({ state: "pending" });
  const attach = () => motion(rich(root, commits, clock.clock), device, w =>
    w.use(follow("job"), material("job", { density: 1, cuts: [0.5] })));
  const world = attach();
  const turn = (ms = 0) => { clock.turn(ms); return frame(world); };
  const pixels = () => {
    const canvas = root.querySelector("canvas")!;
    const { data, width } = canvas.getContext("2d")!.getImageData(0, 0, canvas.width, canvas.height);
    return (x: number, y: number, channel: number) => data[4 * (y * width + x) + channel]!;
  };
  return { world, clock, commits, turn, pixels, attach };
}

function inkInBoth(pixels: ReturnType<ReturnType<typeof setup>["pixels"]>, channel: number, right: number) {
  for (const start of [96, right]) {
    let ink = 0;
    for (let y = 32; y < 64; y++)
      for (let x = start; x < start + 16; x++) if (pixels(x, y, channel) > 120) ink++;
    check(ink > 1, "A cut erased ink at " + start + ", channel " + channel);
  }
}

async function exerciseSubmissions(root: HTMLElement, device: Device, reports: Report[]) {
  const { world, commits, turn, clock, pixels } = setup(root, device);
  const inactive = () => {};
  commits.set(reading(1, inactive));
  const original = turn();
  const gl = device.canvas.getContext("webgl2")!;
  // Force the host to publish the next fit after the GPU command goes
  // out but before the result can reach the visitor's canvas.
  const submit = gl.drawElementsInstanced;
  let interrupted = false;
  gl.drawElementsInstanced = (...args) => {
    submit.apply(gl, args);
    interrupted = true;
    commits.set(reading(3, inactive, { selection: "latest", x: 160 }));
  };
  try {
    commits.set(reading(2, inactive, { selection: "interrupted", next: true }));
    clock.turn(0);
    const pending = world.presentation.get();
    check(pending.state === "pending" && pending.previous === original && interrupted &&
      clock.pending() === 1, "Superseded submission escaped");
    inkInBoth(pixels(), 0, 112);
  } finally {
    gl.drawElementsInstanced = submit;
  }
  check(reports.some(r => r.kind === "skipped" && r.revision === 2), "Missed interrupted revision");
  check(turn().revision === 3 && pixels()(90, 40, 3) === 0, "Replacement was dropped");
  world.use(api.grab("job"));
  const pulled = await hold(clock, { x: 170, y: 46 });
  await pulled.move(0, 16);
  check(frame(world).pieces[0]!.velocity[1] > 0, "Expected an active pull before losing the surface");
  root.style.width = "0";
  world.retry();
  clock.turn(0);
  await pulled.release();
  check(world.presentation.get().state === "stale" && clock.pending() === 0, "Failed draw kept waking");
  root.style.removeProperty("width");
  world.retry();
  check(turn().revision === 3, "Cannot recover the drawing without replaying a host commit");
  const older = reading(4, inactive);
  check(older.state === "ready", "Bad reentry fixture");
  commits.set({ ...older, action() {
    commits.set(reading(5, inactive, { next: true }));
    return null;
  } });
  check(turn().revision === 5, "An old callback replaced a newer fit");
  const proposed = reading(6, inactive);
  check(proposed.state === "ready", "Bad rejection fixture");
  commits.set({ ...proposed, geometry: { cellPx: [NaN, 12], originPx: [0, 0] } });
  check(world.presentation.get().state === "failed" && !root.hasAttribute("data-motion-presented"), "Invalid geometry hid fallback");
  world.dispose();
}

function interruptStep(root: HTMLElement, device: Device) {
  const { world, turn, commits } = setup(root, device);
  commits.set(reading(1, () => {}));
  const initial = turn().pieces[1]!;
  // Start the solver. Strike the *other* piece 8 ms into an 8⅓ ms tick.
  world.impulse("job", point(0.25, 0.5), impulse(0.001, 0));
  turn(8);
  world.impulse("job", point(0.75, 0.5), impulse(initial.mass, 0));
  const travel = (turn(0.4).pieces[1]!.centre[0] - initial.centre[0]) * 1000;
  check(travel > 0 && travel <= 0.4, "1 m/s push for at most 0.4 ms travelled " + travel + " px");
  world.dispose();
}

function refitBeforePaint(root: HTMLElement, device: Device) {
  // Advance the host's time without delivering a display callback.
  const display = handClock(0);
  let now = 0;
  const clock = { ...display.clock, performance: { now: () => now } };
  const commits = signal<Job>(reading(1, () => {}));
  const world = motion(rich(root, commits, clock), device, w =>
    w.use(follow("job"), material("job", {density: 1, cuts: [0.5]})));
  display.turn(0);
  const initial = frame(world).pieces;
  world.impulse("job", point(0.75, 0.5), impulse(0.001, 0));
  now = 50;
  commits.set(reading(2, () => {}, {x: 160}));
  display.turn(0);
  const moved = frame(world).pieces;
  check(moved[0]!.centre[0] === initial[0]!.centre[0] && moved[1]!.centre[0] > initial[1]!.centre[0],
    "A new target took effect before its refit, or the earlier impulse was lost");
  now = 80;
  display.turn(0);
  check(frame(world).pieces[0]!.centre[0] > moved[0]!.centre[0], "The new target never took effect");
  world.dispose();
}

function compareFlights(root: HTMLElement, device: Device) {
  const second = document.body.appendChild(document.createElement("div"));
  second.style.cssText = "position:relative;width:1024px;height:260px";
  const bar = setup(root, device), panel = setup(second, device);
  const inactive = () => {};
  for (const host of [bar, panel]) {
    host.commits.set(reading(1, inactive));
    host.turn();
    host.world.impulse("job", point(0.72, 0.35), impulse(0.0012, -0.0007));
  }
  bar.turn(21);
  bar.commits.set(reading(2, inactive, { next: true, generation: 2 }));
  const changed = bar.turn(29), unchanged = panel.turn(50);
  check(JSON.stringify(changed.pieces) === JSON.stringify(unchanged.pieces), "Changing only ink changed the trajectory");
  check(panel.pixels()(95,40,3) === 255 && bar.pixels()(95,40,3) === 255, "A smaller viewport lost its material");
  const before = unchanged.pieces[1]!;
  panel.commits.set(reading(2, inactive, { size: 24 }));
  const after = panel.turn().pieces[1]!;
  check(Math.abs(before.spin) > 0.1 && before.inertia < after.inertia &&
    Math.abs(before.inertia * before.spin - after.inertia * after.spin) < 1e-11, "Lost angular momentum");
  const gl = device.canvas.getContext("webgl2")!;
  root.style.width = (gl.getParameter(gl.MAX_VIEWPORT_DIMS)[0] + 1) + "px";
  bar.world.retry();
  bar.clock.turn(0);
  check(bar.world.presentation.get().state === "stale", "Oversized surface was accepted");
  root.style.removeProperty("width");
  panel.world.retry();
  check(panel.turn().revision === 2 && panel.pixels()(90,40,3) === 255, "Oversized peer broke the panel");
  bar.world.dispose();
  for (let step = 0; step < 20 && panel.clock.pending(); step++) panel.turn(60);
  check(!panel.clock.pending() && panel.pixels()(88, 38, 3) === 255, "The surviving view did not settle");
  panel.commits.set(reading(3, inactive, { size: 24, next: true }));
  check(panel.clock.pending() === 1 && panel.turn().revision === 3 && !panel.clock.pending(), "Ink alone kept the solver awake");
  panel.world.dispose();
  second.remove();
}

async function bindingLifetime(root: HTMLElement, device: Device, reports: Report[]) {
  const { world, turn, commits, clock } = setup(root, device);
  refuses(() => world.retry());
  const actions: number[] = [];
  const placed = reading(1, () => {});
  check(placed.state === "ready", "Bad action fixture");
  const stop = world.presentation.subscribe(() => { throw Error("Observer"); });
  let observed = 0;
  const observe = world.presentation.subscribe(() => { observed++; });
  const byCell = {
    ...placed, action: (_key: string, _row: number, col: number) =>
      ({generation: 2, activate() { actions.push(col); }}),
  };
  commits.set(byCell);
  check(Number(observed) === 0, "An unpainted fit emitted an extra pending notification");
  check(turn().revision === 1 && observed === 1 && reports.some(r =>
    r.root === root && r.kind === "fault" && r.error.message.includes("Observer")),
    "An observer prevented the committed frame reaching the next listener");
  stop(); observe();
  const press = {x: 87, y: 43};
  await drag(press, {x: 104, y: 43});
  check(actions.length === 0, "A release fired an action from a different cell");
  await mouse({type:"mousePressed", ...press, button:"left",buttons:1});
  commits.set({...byCell, revision: 2});
  turn();
  await mouse({type:"mouseReleased", ...press, button:"left",buttons:0});
  check(actions.join() === "0", "A label-only revision lost the original press");
  commits.set(reading(3, () => {}));
  check(world.presentation.get().state === "failed", "An action generation went backwards");
  const fit = (label: string) => FlexStrip.fit(
    [{key:"job" as const, content:new RichText(label,{end:""})}],
    {maxWidth:40,colorSystem:ColorDepth.TRUECOLOR});
  commits.set({...placed, revision:4, fit:fit("Read")});
  check(world.presentation.get().state === "failed", "Invented colours for an unstyled action");
  commits.set({...placed, revision:5, fit:fit("")});
  const hidden=turn();
  check(hidden.pieces.length===2&&hidden.pieces.every(p=>p.status==="clipped"),
    "A rejected host fit destroyed existing material");
  commits.set({...placed, revision:6});
  check(world.presentation.get().state === "failed", "Failure forgot the last generation");
  const unsupported = (revision: number, style: string, separator?: typeof caller.SEPARATOR_STYLES.powerline) => {
    const content = new RichText("Read", {end:"", style});
    const fit = FlexStrip.fit([{key:"job" as const, content}], {maxWidth:40,colorSystem:ColorDepth.TRUECOLOR, separator});
    commits.set({...byCell, revision, fit});
    const result = world.presentation.get();
    check(result.state === "failed", "Accepted an unsupported treatment");
    return result.error.message;
  };
  check(unsupported(7, "underline #ffffff on #112244").includes("decoration"), "Dropped a decoration");
  check(unsupported(8, "#ffffff on #112244", caller.SEPARATOR_STYLES.slant).includes("separator"), "Dropped an unsupported separator");
  commits.set({...placed, revision:9, selection:null});
  check(turn().pieces.length === 0 && clock.pending() === 0, "Deliberate retirement failed");
  commits.set({...placed, revision:10});
  check(turn().pieces.length === 2, "A new selection did not recover");
  world.dispose();
}

async function brokenReporter(root: HTMLElement) {
  const sentinel = Error("host reporter");
  let received = false;
  const onFailure = (event: ErrorEvent) => {
    if (event.error !== sentinel) return;
    received = true;
    event.preventDefault();
  };
  window.addEventListener("error", onFailure);
  const device = await api.three(() => { throw sentinel; });
  const { world, commits, turn } = setup(root, device);
  try {
    commits.set(reading(1, () => {}));
    const original = turn();
    commits.set(reading(1, () => {}));
    check(received && frame(world) === original, "A reporter failure escaped or retired a good fit");
  } finally {
    window.removeEventListener("error", onFailure);
    world.dispose();
    device.dispose();
  }
}

async function visit() {
  const root = document.getElementById("job")!;
  const button = root.querySelector("button")!;
  // A common host reset overrides the browser's default display for [hidden].
  document.head.appendChild(document.createElement("style")).textContent = "canvas { display:block }";
  await ordinaryButton(root, button);
  await brokenReporter(root);
  const reports: Report[] = [];
  const device = await api.three(event => reports.push(event));
  const empty = signal<Job>({ state: "pending" });
  refuses(() => motion(rich(root, empty), device, w => w.use(follow("job"), follow("job"))));
  refuses(() => material("job", { cuts: [0.6, 0.2], density: 1 }));
  check(!root.querySelector("canvas"), "Failed setup leaked a canvas");

  let subscriptions = 0;
  refuses(() => motion(rich<"job">(root, {
    get() { throw Error("Unreadable initial fit"); },
    subscribe() { subscriptions++; return () => { subscriptions--; }; },
  }), device, w => w.use(follow("job"))));
  check(!subscriptions && !root.querySelector("canvas"), "Failed initial read leaked a binding");
  await bindingLifetime(root, device, reports);
  await exerciseSubmissions(root, device, reports);
  interruptStep(root, device);
  refitBeforePaint(root, device);
  compareFlights(root, device);
  refuses(() => api.scramble({ seconds: 0 }));
  refuses(() => api.scrambleOut({ speed: -1 }));
  refuses(() => api.scramble({ seed: NaN }));
  await animatedInk(device);
  cutCells();
  await layouts(device);
  await illumination(device);
  behaviors(device, reports);
  const { world, commits, turn, clock, pixels, attach } = setup(root, device);
  refuses(attach);
  const actions: string[] = [];
  const act = (name: string) => () => { actions.push(name); };
  commits.set(reading(1, act("first")));
  check(clock.pending() === 1 && turn().pieces.length === 2 && clock.pending() === 0, "Expected one idle paint");
  inkInBoth(pixels(), 0, 112);
  const square = frame(world).pieces[0]!;
  const inertia = square.mass * (0.032 ** 2 + 0.032 ** 2) / 12;
  check(Math.abs(square.inertia / inertia - 1) < 1e-5, "Cut faces changed a square's inertia");
  await click({ x: 92, y: 42 });

  refuses(() => world.impulse("job", point(1, 0.5), impulse(0.002, 0)));
  // A JavaScript caller can reverse the arguments even when both pairs
  // land inside the control. The units alone must rule out this strike.
  refuses(() => Reflect.apply(world.impulse, world, ["job", impulse(0.75, 0.5), point(0.25, 0.25)]));
  check(clock.pending() === 0, "An invalid command woke the mount");
  world.impulse("job", point(0.75, 0.5), impulse(0.0015, 0));
  check(clock.pending() === 1, "An impulse should wake one display frame");
  const active = turn(50);
  check([active.simulationMs, active.submissionMs, active.copyMs].every(n => Number.isFinite(n) && n >= 0) &&
    active.omittedSeconds === 0, "Frame did not account for work");
  const flight = active.pieces;
  const right = Math.round(flight[1]!.centre[0] * 1000 - 16);
  check(right > 130 && Math.abs(flight[1]!.angle) < 0.0001, "A centred impulse missed the selected centre");
  inkInBoth(pixels(), 0, right);
  const at = { x: 90, y: 46 };
  await mouse({ type: "mousePressed", ...at, button: "left", buttons: 1 });
  commits.set(reading(2, act("next"), { generation: 2, next: true }));
  const changed = turn();
  check(JSON.stringify(changed.pieces) === JSON.stringify(flight), "Ink changed motion during flight");
  inkInBoth(pixels(), 1, right);
  check(pixels()(122, 48, 3) === 0, "There is still paint across a gap");
  await mouse({ type: "mouseReleased", ...at, button: "left", buttons: 0 });
  await click({ x: 122, y: 48 });
  await click({ x: right + 8, y: 48 });
  check(actions.join(",") === "first,next", "Gap or old press activated " + actions);

  commits.set(reading(3, act("moved"), { generation: 2, size: 24, x: 22 }));
  const moving = flight[1]!;
  const resized = turn().pieces[1]!;
  check(resized.size[0] > moving.size[0] && Math.abs(resized.mass - moving.mass) < 1e-9 &&
    Math.abs(resized.velocity[0] - moving.velocity[0]) < 1e-6 && Math.abs(resized.centre[0] - moving.centre[0]) < 1e-8,
    "Refitting a moving piece changed its mass, speed or position");
  turn(25);
  commits.set(reading(4, act("return"), { generation: 2 }));
  check(turn(25).pieces[1]!.velocity[0] < 0, "An interrupted target lost travel");
  commits.set(reading(5, act("new"), { selection: "replacement", opaqueRight: true }));
  check(turn().pieces[1]!.velocity[0] === 0 && clock.pending() === 0, "Replacement inherited the retired body");
  const beforeLate = reports.length;
  commits.set(reading(4, act("late")));
  check(clock.pending() === 0 && reports.slice(beforeLate).some(r => r.kind === "skipped" && r.revision === 4 && r.root === root), "Old fit revived");

  // The right display-only piece is closer and rotates over the left action.
  world.impulse("job", point(0.75, 0.18), impulse(-0.0011, 0));
  const overlap = turn(50).pieces[1]!;
  check(Math.abs(overlap.angle) > 0.5 && overlap.centre[0] < 0.11, "No rotated overlap");
  await click({ x: Math.round(overlap.centre[0] * 1000), y: 48 });
  check(actions.join(",") === "first,next", "Clicked through opaque material");
  world.use(api.grab("job"));
  commits.set(reading(6, act("recover"), { selection: "again", opaqueRight: true }));
  const home = turn().pieces[1]!;
  const held = await hold(clock, { x: 132, y: 48 });
  await held.move(0, 18);
  settle(clock, "A held display-only piece");
  const seated = frame(world);
  check(seated.pieces[1]!.centre[1] > home.centre[1] && seated.pieces[0]!.centre[1] === square.centre[1],
    "The grip missed the display-only half or pulled its neighbor");
  const extension = device.canvas.getContext("webgl2")!.getExtension("WEBGL_lose_context")!;
  const beforeLoss = reports.length;
  extension.loseContext();
  await until("an idle context loss", () => world.presentation.get().state === "stale");
  const stale = world.presentation.get();
  check(stale.state === "stale" && stale.previous === seated, "Lost the prior observation");
  await held.release();
  check(!clock.pending(), "A late release woke the lost device");
  world.retry();
  check(reports.slice(beforeLoss).filter(r => r.kind === "fault").length === 1, "One outage produced repeated faults");
  let fallback = 0;
  button.onclick = () => { fallback++; };
  await click(at);
  await click(centre(button));
  check(actions.join(",") === "first,next" && fallback === 1, "The original control did not regain pointer input");
  extension.restoreContext();
  await until("restoration wakes one redraw", () => clock.pending() === 1);
  check(turn().sample > seated.sample, "Restoration did not repaint");
  settle(clock, "The restored job");
  check(frame(world).pieces[1]!.centre[1] === home.centre[1], "A stale grip survived device loss");
  inkInBoth(pixels(), 0, 112);
  await click(at);
  check(actions.at(-1) === "recover", "The restored piece did not activate");

  commits.set({ state: "failed", revision: 7, error: Error("Host declined") });
  check(!root.hasAttribute("data-motion-presented") && world.presentation.get().state === "failed", "No native fallback");
  check(reports.some(r => r.kind === "fault" && r.root === root && r.revision === 7 && r.error.message.includes("Host declined")),
    "Rejected fit lost its scope or failure");
  refuses(() => world.retry());
  commits.set(reading(8, act("remount")));
  turn();
  const carried = await hold(clock, at);
  await carried.move(0, 8);
  check(frame(world).pieces[0]!.velocity[1] > 0, "The remounted job could not be picked up");
  const unsubscribe = world.presentation.subscribe(() => {
    if (world.presentation.get().state === "disposed") commits.set(reading(9, act("remount")));
  });
  world.dispose();
  unsubscribe();
  check(world.presentation.get().state === "disposed", "An observer revived a world during disposal");
  world.dispose();
  check(!clock.pending() && !root.querySelector("canvas"), "Disposal leaked work");
  refuses(() => world.impulse("job", point(0, 0), impulse(0, 0)));
  const replacement = attach();
  device.dispose();
  refuses(attach);
  clock.turn(0);
  await carried.release();
  check(!clock.pending() && actions.at(-1) === "recover", "The replacement inherited a disposed grip");
  check(frame(replacement).revision === 9, "Device close invalidated an active mount");
  const gl = device.canvas.getContext("webgl2")!;
  replacement.dispose();
  check(gl.isContextLost(), "The final lease kept its rendering context");
  return "live material";
}

land(visit());
