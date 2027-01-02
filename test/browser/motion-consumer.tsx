// This file is copied to a clean installation, compiled there and loaded by the browser.
import { StrictMode, useCallback, useLayoutEffect } from "react";
import { createRoot } from "react-dom/client";
import { flushSync } from "react-dom";
import { ColorDepth, FlexStrip, RichText } from "@promptctl/rich-js";
import { observable } from "mobx";
import { observe } from "@promptctl/motion/mobx";
import {
  afterAssembly, assemble, chain, deposit, drive, elements, environment, events, follow, free,
  gather, grab, heat, hold, impulse, initial, kick, material, motion, observeTouches, point,
  population, rail, replace, rich, shatter, signal, solid, strike, thermal, three, transfer, weld,
  type Clock, type ControlPoint, type Device, type Elements, type Impulse, type Layout,
  type Observation, type RichCommit, type Rule, type Setup, type Vec, type World,
} from "@promptctl/motion";

export * as api from "@promptctl/motion";
export { observe, observable, ColorDepth, FlexStrip, RichText };
export { runInAction } from "mobx";
export { SEPARATOR_STYLES, DEFAULT_TERMINAL_THEME } from "@promptctl/rich-js";

export function graphics() {
  return three(event => {
    if (event.kind === "fault") console.error(event.root, event.error);
    else console.info(event.root, event.reason);
  });
}

export function mount(root: HTMLElement, button: HTMLButtonElement, device: Device) {
  const commits = signal<RichCommit<"job">>({ state: "pending" });
  const world = motion(rich(root, commits), device, w => w.use(follow("job"), grab("job")));
  let revision = 0;
  function update(label: string, x: number, generation: number) {
    button.textContent = label;
    const content = new RichText(label, { style: "bold #fff1b8 on #46367c", end: "" });
    const fit = FlexStrip.fit([{ key: "job" as const, content }], {
      maxWidth: 24, colorSystem: ColorDepth.TRUECOLOR,
    });
    commits.set({
      state: "ready", revision: ++revision, selection: "jobs", fit,
      geometry: { cellPx: [12, 24], originPx: [x, 36] },
      action: () => ({ generation, activate: () => button.click() }),
    });
  }
  update("Build", 24, 1);
  return {
    update,
    world,
    dispose() { world.dispose(); },
  };
}

type Job = { id: string; label: string; run(): void };

function Button({ job, layout }: { job: Job; layout: Elements<string> }) {
  const bind = useCallback((node: HTMLButtonElement | null) =>
    node ? layout.bind(job.id, node) : undefined, [layout, job.id]);
  return <button ref={bind} type="button" onClick={job.run}>{job.label}</button>;
}

function Jobs({ jobs, layout }: { jobs: Job[]; layout: Elements<string> }) {
  useLayoutEffect(() => { layout.commit("release"); });
  return <>{jobs.map(job => <Button key={job.id} layout={layout} job={job} />)}</>;
}

export function panel(root: HTMLElement, device: Device, clock: Clock) {
  const layout = elements<string>(root, clock);
  const world = motion(layout, device, w => {
    w.use(follow("build"), follow("tests"), follow("deploy"));
  });
  const react = createRoot(root.appendChild(document.createElement("div")));
  return {
    world, layout,
    render(jobs: Job[]) {
      flushSync(() => react.render(<StrictMode><Jobs jobs={jobs} layout={layout} /></StrictMode>));
    },
    dispose() { react.unmount(); world.dispose(); },
  };
}

export function jobFeed(settings: { notify: boolean }) {
  const finished = events<Impulse>();
  const notify = observe(() => settings.notify);
  return {
    connect(world: World<"job">) {
      return world.select(notify, on => on ? [kick("job", finished)] : []);
    },
    complete() { finished.emit(impulse(0.001, 0)); },
  };
}

export function pinJob(world: World<string>) {
  const surface = { friction: 0, restitution: 0.3 };
  world.use(solid("job", surface), solid("tests", surface));
  const drive = world.use(hold("job"));
  return [
    replace(drive, free("job")),
    strike("job", point(0.5, 0.5), impulse(0.001, 0)),
  ] as const;
}

export function movingStop(w: Setup<"job" | "stop">) {
  const speed = signal(0.2);
  const started = events<Impulse>(), finished = events<Impulse>();
  w.use(hold("stop", { speed }), kick("job", started), kick("job", finished));

  const locked = signal(false);
  w.select(locked, on => on ? [hold("job")] : []);
  w.select(locked, on => on ? [] : [follow("job")]);
  return { speed, started, finished, locked };
}

export function typePress(w: Setup<string>) {
  const end = (key: string) => ({ key, at: point(0.5, 0.5) });
  const slide = (key: string) => rail(end("bed"), end(key), { axis: "x" });
  const face = { friction: 0, restitution: 0 };
  w.use(observeTouches(), slide("letter"), grab("letter"), solid("letter", face),
    free("block"), initial("block", { offset: [0.075, 0] }), solid("block", face));
  const punch = w.use(drive("letter", { x: 0.001, y: 0 }));
  const latch = w.use(weld(end("bed"), end("block")));
  return {
    coast: replace(punch, free("letter")),
    retract: replace(punch, follow("letter")),
    unlatch: replace(latch, slide("block")),
  };
}

export function stamped(frame: Observation<string>) {
  return frame.touches?.some(({ a, b }) =>
    (a.key === "letter" && b.key === "block") ||
    (b.key === "letter" && a.key === "block")) === true;
}

export function suspendLoad(w: Setup<string>) {
  const modulus = signal(105000);
  const load = signal(0.05);
  const end = (key: string, u = 0.5) => ({ key, at: point(u, 0.5) });
  w.use(
    hold("bracket", { speed: 0.25 }),
    material("gate", {
      density: 1, cuts: [],
      elastic: { depth: 0.005, modulus, drag: 18, maxStrain: 0.15 },
    }),
    grab("gate"), solid("gate", { friction: 0.3, restitution: 0 }),
    weld(end("bracket"), end("gate", 0)),
    weld(end("gate", 0.98), end("weight")),
    material("weight", { density: 0.5, cuts: [] }),
    drive("weight", { x: 0, y: load }),
  );
  return { load, modulus };
}

export function heatRow(w: Setup<"heater" | "plate">) {
  const ambient = signal(300);
  const sparks = population({ mass: 1.5e-6, area: 1.2e-4 });
  const metal = { specificHeat: 140, convection: 160, emissivity: 0.75 };
  w.use(
    environment({ kelvin: ambient }),
    sparks,
    thermal(sparks, { specificHeat: 140, kelvin: 900, convection: 150, emissivity: 0.8 }),
    thermal("heater", { ...metal, kelvin: 620 }),
    thermal("plate", { ...metal, kelvin: 300 }),
  );
  return { ambient, sparks };
}

export function ruptureSupport(w: Setup<"wall" | "beam" | "floor">) {
  const strength = signal(32000);
  const toughness = signal(0.45);
  const surface = { friction: 0.35, restitution: 0.1 };
  const end = (key: "wall" | "beam", u = 0.5) => ({ key, at: point(u, 0.5) });
  w.use(
    environment({ kelvin: 300 }),
    hold("wall"),
    free("beam"),
    solid("beam", surface),
    material("beam", {
      density: 2,
      cuts: [],
      elastic: { depth: 0.008, modulus: 45000, drag: 4, maxStrain: 0.16 },
      fracture: { strength, toughness },
    }),
    thermal("beam", { specificHeat: 220, kelvin: 540, convection: 120, emissivity: 0.75 }),
    weld(end("wall"), end("beam", 0)),
    hold("floor", { speed: 2.5 }),
    solid("floor", surface),
    material("floor", { density: 4, cuts: [] }),
    thermal("floor", { specificHeat: 220, kelvin: 300, convection: 120, emissivity: 0.7 }),
  );
  return { strength, toughness };
}

export function badge(world: Setup<string>, key: string) {
  world.use(
    material(key, { density: 2, cuts: [0.5] }),
    solid(key, { friction: 0.25, restitution: 0.1, fragmentContacts: "scene" }),
  );
  return world.use(gather(key, { supply: { from: "stock", offset: [0, 0.056] } }));
}

export function switchDrawings(world: World<string>) {
  const exit = shatter({ front: "left-to-right", speed: 0.18 });
  const enter = assemble({ supply: "new", offset: [-0.025, 0.055] });
  const transition = world.use(chain(exit, "lastBreak", enter));
  return {
    retireWhenSeated() { world.commit(afterAssembly(exit)); },
    dispose: transition,
  };
}

// [LAW:types-are-the-program] Verify the declarations shipped to strict consumers.
type Key = "job" | "stop";
function inputs(world: World<Key>, setup: Setup<Key>) {
  world.commit(transfer("job", {
    add: { from: "hopper", mass: 0.0016, velocity: [0, 0] },
  }));
  const at: ControlPoint = point(0.75, 0.25);
  const push: Impulse = impulse(0.001, -0.001);
  world.impulse("job", at, push);
  // @ts-expect-error A checked pair cannot grow extra components.
  push.push(3);
  // @ts-expect-error The point and impulse have different units.
  world.impulse("job", push, at);

  const settings = observable({ speed: 1, bounce: 0.1 });
  const speed = observe(() => settings.speed);
  const restitution = observe(() => settings.bounce);
  const kicks = events<Impulse>();
  const rules: Rule<Key>[] = [follow("job"), hold("stop", { speed }), kick("job", kicks)];
  for (const key of ["job", "stop"] as const) {
    rules.push(solid(key, { friction: 0.3, restitution }));
  }
  setup.use(...rules);
  world.select(signal(true), on => on ? rules : []);
  kicks.emit(push);
  // @ts-expect-error A kick cannot introduce a new key.
  world.use(kick("other", kicks));
  // @ts-expect-error Selected keys must belong to this setup too.
  setup.select(speed, value => [hold("other", { speed: value })]);
  // @ts-expect-error A layout spring cannot accept a pin speed.
  follow("job", { speed });
  // @ts-expect-error A kick stream cannot supply speed.
  hold("stop", { speed: kicks });
  // @ts-expect-error A speed reading cannot supply kicks.
  kick("job", speed);
  // @ts-expect-error Speed must be numeric.
  hold("stop", { speed: signal("fast") });
  // @ts-expect-error The contact coefficient must be numeric.
  solid("job", { friction: signal(false), restitution: 0 });
  // @ts-expect-error Density belongs to the admitted sheet.
  material("job", { density: signal(1), cuts: [] });
  // @ts-expect-error Cuts are fixed at admission too.
  material("job", { density: 1, cuts: signal([0.5]) });
  // @ts-expect-error A control point cannot supply an impulse.
  kick("job", events<ControlPoint>());
  // @ts-expect-error Unmeasured pairs need conversion at the source.
  kick("job", events<Vec>());
  // @ts-expect-error Emission requires a measured impulse.
  kicks.emit([0.001, 0]);
  // @ts-expect-error Foreign key rejected on thermal rule.
  setup.use(thermal("other", { specificHeat: 400 }));
  // @ts-expect-error Foreign key rejected on heat operation.
  world.commit(heat("other", { kelvin: 500 }));
  // @ts-expect-error Heat operation accepts either joules or kelvin, not both.
  heat("job", { joules: 10, kelvin: 400 });
  // @ts-expect-error Deposit requires a Population rule handle.
  deposit(follow("job"), [{ at: [0, 0] }]);
  // @ts-expect-error Fracture thresholds must be numeric or numeric readings.
  material("job", { density: 1, cuts: [], elastic: { depth: 0.005, modulus: 50000, drag: 1, maxStrain: 0.1 }, fracture: { strength: "weak", toughness: 1 } });
  // @ts-expect-error Fracture requires elastic material at compile time.
  material("job", { density: 1, cuts: [], fracture: { strength: 40000, toughness: 1 } });
  // @ts-expect-error A canvas alone does not prove device initialization.
  const impostor: Device = { canvas: document.createElement("canvas"), dispose() {} };
  // @ts-expect-error The constructor owns material validation.
  const forged: Rule<"job"> = { kind: "material", key: "job", density: -1, cuts: [] };
  // @ts-expect-error Prepared material comes from a layout adapter.
  const unsupported: Layout<"job"> = { root: document.body, clock: window, commits: signal({ state: "pending" }) };
}
