import { observable, runInAction } from "mobx";
import {
  MotionError,
  contactStress,
  cord,
  damper,
  deposit,
  drive,
  environment,
  events,
  follow,
  free,
  grab,
  heat,
  hold,
  impulse,
  kick,
  lamp,
  material,
  pivot,
  point,
  population,
  rail,
  samples,
  signal,
  solid,
  spring,
  strike,
  thermal,
  transfer,
  weld,
  type Checkpoint,
  type Contact,
  type Exchange,
  type Frame,
  type Impulse,
  type Observation,
  type Operation,
  type Recording,
  type Rule,
  type Setup,
  type World,
} from "@promptctl/motion";
import { observe } from "@promptctl/motion/mobx";
import type { Device } from "@promptctl/motion";
import { mountBenchHost, type HostKind, type LayoutSpec } from "./motion-hosts";

export const sceneIds = [
  "elastic",
  "joints",
  "impacts",
  "thermal",
  "fracture",
] as const;
export type SceneId = (typeof sceneIds)[number];

export type ParsedHash =
  | { readonly kind: "default" }
  | { readonly kind: "anchor"; readonly target: "demo" | "top" }
  | { readonly kind: "scene"; readonly scene: SceneId }
  | { readonly kind: "invalid"; readonly raw: string };

// [LAW:parse-dont-validate] Parse URL fragments once into a closed sum type so
// in-page anchors preserve the active scene and invalid links fail visibly.
export function parseHash(hash: string): ParsedHash {
  const body = hash.startsWith("#") ? hash.slice(1) : hash;
  if (!body) return { kind: "default" };
  if (body === "demo" || body === "top")
    return { kind: "anchor", target: body };
  const params = new URLSearchParams(body);
  const candidate = params.get("scene");
  if (
    candidate &&
    body === `scene=${candidate}` &&
    (sceneIds as readonly string[]).includes(candidate)
  )
    return { kind: "scene", scene: candidate as SceneId };
  return { kind: "invalid", raw: hash };
}

export interface SliderKnob {
  readonly kind: "slider";
  readonly id: string;
  readonly label: string;
  readonly min: number;
  readonly max: number;
  readonly step: number;
  readonly read: () => number;
  readonly format: (value: number) => string;
  readonly write: (value: number) => void;
}

export interface ChoiceKnob {
  readonly kind: "choice";
  readonly id: string;
  readonly label: string;
  readonly options: ReadonlyArray<{
    readonly value: string;
    readonly label: string;
  }>;
  readonly read: () => string;
  readonly write: (value: string) => void;
  readonly remount?: boolean;
}

export type SceneKnob = SliderKnob | ChoiceKnob;

export interface MetricReading {
  readonly label: string;
  readonly value: string;
}

export interface ForecastTraces {
  readonly caption: string;
  readonly activeLabel: string;
  readonly baselineLabel: string;
  readonly active: readonly number[];
  readonly baseline: readonly number[];
}

export interface BenchAction {
  readonly id: string;
  readonly label: string;
  readonly tone?: "accent";
  readonly disabled?: boolean;
  readonly pressed?: boolean;
  readonly run: () => void;
}

export interface BenchSnapshot {
  readonly status: string;
  readonly actions: readonly BenchAction[];
  readonly metrics: readonly MetricReading[];
  readonly forecast?: ForecastTraces;
}

export interface BenchController<K extends string = string> {
  readonly keys: readonly K[];
  readonly setup: (world: Setup<K>) => void;
  readonly connect: (
    world: World<K>,
    syncLayout: (spec: LayoutSpec<K>) => void,
    notify: () => void,
  ) => {
    readonly activate: (key: K) => void;
    readonly onFrame: (frame: Frame<K>) => void;
    readonly snapshot: () => BenchSnapshot;
    readonly dispose: () => void;
  };
}

export interface MountedBench {
  readonly world: World<string>;
  readonly onFrame: (frame: Frame<string>) => void;
  readonly snapshot: () => BenchSnapshot;
  readonly dispose: () => void;
}

export interface SceneRuntime {
  readonly id: SceneId;
  readonly title: string;
  readonly eyebrow: string;
  readonly summary: string;
  readonly hasForecast?: boolean;
  readonly notes: ReadonlyArray<{
    readonly title: string;
    readonly body: string;
  }>;
  readonly knobs: readonly SceneKnob[];
  readonly subscribeKnobs: (listener: () => void) => () => void;
  readonly mountRevision: () => string;
  readonly mountBench: (
    kind: HostKind,
    stage: HTMLElement,
    device: Device,
    notify: () => void,
    onError: (error: unknown) => void,
  ) => MountedBench;
}

function bindBench<K extends string>(
  factory: (onError: (error: unknown) => void) => BenchController<K>,
): SceneRuntime["mountBench"] {
  return (kind, stage, device, notify, onError) => {
    const bench = factory(onError);
    let forwardActivate: (key: K) => void = () => {};
    const host = mountBenchHost(
      kind,
      stage,
      device,
      bench.keys,
      bench.setup,
      (key) => forwardActivate(key),
    );
    const connected = bench.connect(
      host.world,
      (spec) => host.show(spec),
      notify,
    );
    forwardActivate = connected.activate;
    return {
      world: host.world as unknown as World<string>,
      onFrame: (frame) => connected.onFrame(frame as Frame<K>),
      snapshot: connected.snapshot,
      dispose() {
        connected.dispose();
        host.dispose();
      },
    };
  };
}

const palette = {
  mint: "#63e5c3",
  lilac: "#bea6ff",
  peach: "#ffb37b",
  sky: "#7cc6fe",
  rose: "#ff9bb3",
};

const elasticDepth = 0.005;
const elasticPatchArea = 0.002 * elasticDepth;

// [LAW:parse-dont-validate] Group only the solved witnesses of the latest
// contact interval and pair before computing patch pressure and shear.
export function latestContactStress<K>(
  contacts: ReadonlyArray<Contact<K>>,
  area = elasticPatchArea,
) {
  const last = contacts.at(-1);
  if (!last) return null;
  const patch = contacts.filter(
    (c) =>
      c.time === last.time &&
      c.duration === last.duration &&
      c.a.key === last.a.key &&
      c.b.key === last.b.key,
  );
  const stress = contactStress(patch, area);
  if (!stress) return null;
  return {
    pair: `${String(last.a.key)}↔${String(last.b.key)}`,
    pressure: stress.pressure,
    shear: stress.shear,
  };
}

function subscribeReadings(
  readings: ReadonlyArray<{ subscribe(fn: () => void): () => void }>,
  listener: () => void,
) {
  const stops = readings.map((r) => r.subscribe(listener));
  return () => {
    for (const stop of stops) stop();
  };
}

function pieceByKey<K>(sample: Observation<K>, key: K) {
  return sample.pieces.find((p) => p.key === key);
}

function piecesByKey<K>(sample: Observation<K>, key: K) {
  return sample.pieces.filter((p) => p.key === key);
}

// [LAW:effects-at-boundaries] Sample two diverging futures from a short-lived
// fork without mutating the running world or holding its display callbacks.
function sampleForecast<K>(
  saved: Checkpoint<K>,
  targetKey: K,
  operation: Operation<K>,
): { active: number[]; baseline: number[] } {
  function trace(op?: Operation<K>) {
    const branch = saved.fork();
    try {
      const start = piecesByKey(branch.advance(0), targetKey);
      const meanX = (obs: Observation<K>) => {
        const parts = piecesByKey(obs, targetKey);
        if (!parts.length) return 0;
        const totalMass = parts.reduce((s, p) => s + p.mass, 0);
        return (
          parts.reduce((s, p) => s + p.centre[0] * p.mass, 0) / (totalMass || 1)
        );
      };
      const origin = start.length
        ? start.reduce((s, p) => s + p.centre[0] * p.mass, 0) /
          (start.reduce((s, p) => s + p.mass, 0) || 1)
        : 0;
      if (op) branch.commit(op);
      const points = [0];
      for (let step = 0; step < 30; step++) {
        const next = meanX(branch.advance(1 / 120));
        points.push(1000 * Math.abs(next - origin));
      }
      return points;
    } finally {
      branch.dispose();
    }
  }
  return { active: trace(operation), baseline: trace() };
}

function createElasticScene(): SceneRuntime {
  type Key = "bracket" | "beam" | "load" | "anvil";
  const keys: readonly Key[] = ["bracket", "beam", "load", "anvil"];
  const state = observable({
    loadMn: 24,
    modulusKpa: 160,
    pinSpeed: 0.3,
  });
  const loadN = observe(() => state.loadMn / 1000);
  const modulusPa = observe(() => state.modulusKpa * 1000);
  const pinSpeed = observe(() => state.pinSpeed);
  const surface = { friction: 0.08, restitution: 0 };

  return {
    id: "elastic",
    eyebrow: "Scene 01 · Deformable material & continuous load",
    title: "Elastic beam & persistent load",
    summary:
      "A continuous rectangular strip bends under a welded tip drive, retunes Young’s modulus live under load, bears on a toggleable anvil stop with pressure and shear readings, and sleeps at static equilibrium.",
    notes: [
      {
        title: "Persistent equilibrium",
        body: "Slide Tip load or Young’s modulus. Rapier retains the continuous tip force across steps and puts the bent beam to sleep once internal stress balances the load.",
      },
      {
        title: "Anvil contact stress",
        body: "With Anvil solid active, downward load presses the deformed lower surface onto the stop. Shift pin slides the loaded beam across the anvil to generate shear stress.",
      },
      {
        title: "Detach & grab",
        body: "Drag the beam or tip load directly on either canvas, or toggle Tip weld to release the beam and let it recoil while the load returns to its layout seat.",
      },
    ],
    knobs: [
      {
        kind: "slider",
        id: "load-mn",
        label: "Tip load",
        min: -20,
        max: 44,
        step: 2,
        read: () => state.loadMn,
        format: (v) => `${v >= 0 ? "+" : ""}${v} mN`,
        write: (v) => runInAction(() => void (state.loadMn = v)),
      },
      {
        kind: "slider",
        id: "modulus-kpa",
        label: "Young’s modulus",
        min: 80,
        max: 520,
        step: 20,
        read: () => state.modulusKpa,
        format: (v) => `${v} kPa`,
        write: (v) => runInAction(() => void (state.modulusKpa = v)),
      },
      {
        kind: "slider",
        id: "pin-speed",
        label: "Pin speed",
        min: 0.1,
        max: 1.0,
        step: 0.1,
        read: () => state.pinSpeed,
        format: (v) => `${v.toFixed(1)} m/s`,
        write: (v) => runInAction(() => void (state.pinSpeed = v)),
      },
    ],
    subscribeKnobs: (listener) =>
      subscribeReadings([loadN, modulusPa, pinSpeed], listener),
    mountRevision: () => "elastic",
    mountBench: bindBench<Key>((onError) => {
      const welded = signal(true);
      const anvilSolid = signal(true);
      const end = (key: Key, u: number) => ({ key, at: point(u, 0.5) });

      return {
        keys,
        setup(w) {
          w.use(
            hold("bracket", { speed: pinSpeed }),
            free("beam"),
            grab("beam"),
            solid("beam", surface),
            material("beam", {
              density: 1,
              cuts: [],
              elastic: {
                depth: elasticDepth,
                modulus: modulusPa,
                drag: 22,
                maxStrain: 0.16,
              },
            }),
            material("load", { density: 2.2, cuts: [] }),
            grab("load"),
            hold("anvil", { speed: pinSpeed }),
            weld(end("bracket", 0.95), end("beam", 0)),
          );
          // [LAW:types-are-the-program] Couple tip attachment and drive in one
          // selector so detaching seats the load instead of dropping off-screen.
          w.select(welded, (attached) =>
            attached
              ? [
                  weld(end("beam", 0.98), end("load", 0.05)),
                  drive("load", { x: 0, y: loadN }),
                ]
              : [follow("load")],
          );
          w.select(anvilSolid, (enabled) =>
            enabled ? [solid("anvil", surface)] : [],
          );
        },
        connect(world, syncLayout, notify) {
          let shifted = false;
          let plucks = 0;
          const gen = { bracket: 0, beam: 0, load: 0, anvil: 0 };
          let lastFrame: Frame<Key> | null = null;
          let lastBeamEnergy = -1;
          let heldStress: ReturnType<typeof latestContactStress> = null;
          let totalDriveWork = 0;
          let totalElasticWork = 0;
          let totalDampingLoss = 0;

          function layout(): LayoutSpec<Key> {
            const isWelded = welded.get();
            const isSolid = anvilSolid.get();
            return {
              selection: "elastic-bench",
              separator: "plain",
              rows: [
                [
                  {
                    key: "bracket",
                    label: shifted ? "Pin >>" : "Pin",
                    color: palette.mint,
                    columns: 8,
                    offsetColumns: shifted ? 4 : 0,
                    generation: gen.bracket,
                    pressed: shifted,
                  },
                  {
                    key: "beam",
                    label: "Elastic beam",
                    color: palette.lilac,
                    columns: 14,
                    generation: gen.beam,
                  },
                  {
                    key: "load",
                    label: isWelded ? "Load" : "Loose",
                    color: palette.peach,
                    columns: 7,
                    offsetColumns: 1,
                    generation: gen.load,
                    pressed: isWelded,
                  },
                ],
                [],
                [
                  {
                    key: "anvil",
                    label: isSolid ? "Anvil ON" : "Anvil OFF",
                    color: palette.sky,
                    columns: 13,
                    offsetColumns: 10,
                    generation: gen.anvil,
                    pressed: isSolid,
                  },
                ],
              ],
            };
          }

          function pushLayout() {
            syncLayout(layout());
            notify();
          }

          function toggleShift() {
            shifted = !shifted;
            gen.bracket++;
            pushLayout();
          }

          function toggleWeld() {
            welded.set(!welded.get());
            gen.load++;
            pushLayout();
          }

          function toggleAnvil() {
            const next = !anvilSolid.get();
            anvilSolid.set(next);
            if (!next) heldStress = null;
            gen.anvil++;
            pushLayout();
          }

          function pluck() {
            try {
              world.impulse("beam", point(0.82, 0.5), impulse(0, -0.0009));
              plucks++;
              notify();
            } catch (error) {
              onError(error);
            }
          }

          syncLayout(layout());

          return {
            activate(key) {
              if (key === "bracket") toggleShift();
              else if (key === "beam") pluck();
              else if (key === "load") toggleWeld();
              else toggleAnvil();
            },
            onFrame(frame) {
              lastFrame = frame;
              totalDriveWork += frame.driveWork;
              totalElasticWork += frame.elasticWork;
              totalDampingLoss += frame.dampingLoss;
              // [LAW:no-ambient-temporal-coupling] Preserve the resting contact
              // reading once the soft strip sleeps on the anvil (even if the
              // welded load sleeps a tick later); clear only when the strip's
              // own deformation state advances without contact or anvil turns off.
              const beamEnergy = frame.deformations[0]?.energy ?? -1;
              if (!anvilSolid.get()) {
                heldStress = null;
              } else if (frame.contacts.length > 0) {
                heldStress = latestContactStress(frame.contacts);
              } else if (beamEnergy !== lastBeamEnergy) {
                heldStress = null;
              }
              lastBeamEnergy = beamEnergy;
            },
            snapshot() {
              const deformation = lastFrame?.deformations[0];
              const strainPct = deformation
                ? `${(deformation.strain * 100).toFixed(1)}%${deformation.withinLimit ? "" : " (over limit)"}`
                : "—";
              const elasticUj = deformation
                ? `${(deformation.energy * 1e6).toFixed(0)} µJ`
                : "—";
              const pressure = heldStress
                ? `${heldStress.pressure.toFixed(1)} Pa`
                : "0.0 Pa";
              const shear = heldStress
                ? `${heldStress.shear.toFixed(1)} Pa`
                : "0.0 Pa";
              return {
                status: `Weld ${welded.get() ? "attached" : "released"} · Anvil ${anvilSolid.get() ? "solid" : "clear"} · Pin ${shifted ? "shifted" : "home"} · ${plucks} pluck${plucks === 1 ? "" : "s"}`,
                actions: [
                  {
                    id: "pluck",
                    label: "Pluck beam",
                    tone: "accent",
                    run: pluck,
                  },
                  {
                    id: "shift-pin",
                    label: shifted ? "Return pin" : "Shift pin",
                    pressed: shifted,
                    run: toggleShift,
                  },
                  {
                    id: "toggle-weld",
                    label: welded.get() ? "Release weld" : "Weld load",
                    pressed: welded.get(),
                    run: toggleWeld,
                  },
                  {
                    id: "toggle-anvil",
                    label: anvilSolid.get() ? "Anvil solid" : "Anvil off",
                    pressed: anvilSolid.get(),
                    run: toggleAnvil,
                  },
                ],
                metrics: [
                  { label: "Peak strain", value: strainPct },
                  { label: "Elastic energy", value: elasticUj },
                  { label: "Normal pressure", value: pressure },
                  { label: "Shear stress", value: shear },
                  {
                    label: "Work (drive / tune / drag)",
                    value: `${(totalDriveWork * 1e6).toFixed(0)} / ${(totalElasticWork * 1e6).toFixed(0)} / ${(totalDampingLoss * 1e6).toFixed(0)} µJ`,
                  },
                ],
              };
            },
            dispose() {},
          };
        },
      };
    }),
  };
}

type CouplerKind = "spring" | "cord" | "pivot" | "weld" | "none";
const couplerChoices: ReadonlyArray<{ value: CouplerKind; label: string }> = [
  { value: "spring", label: "Spring + damper" },
  { value: "cord", label: "Cord (45 mm)" },
  { value: "pivot", label: "Pivot" },
  { value: "weld", label: "Weld" },
  { value: "none", label: "Uncoupled" },
];

function createJointsScene(): SceneRuntime {
  type Key = "leftStop" | "guide" | "carriage" | "rightStop" | "bob";
  const keys: readonly Key[] = [
    "leftStop",
    "guide",
    "carriage",
    "rightStop",
    "bob",
  ];
  const state = observable({
    driveMn: 18,
    coupler: "spring" as CouplerKind,
    stiffness: 1.8,
    damping: 0.06,
  });
  const driveN = observe(() => state.driveMn / 1000);
  const coupler = observe(() => state.coupler);
  const stiffness = observe(() => state.stiffness);
  const damping = observe(() => state.damping);
  const surface = { friction: 0.25, restitution: 0.05 };

  return {
    id: "joints",
    eyebrow: "Scene 02 · Rail drive, couplers & pointer grip",
    title: "Rail, coupler & grip",
    summary:
      "A rail-mounted carriage pushes under continuous horizontal force between solid stops while towing a suspended bob through a live-switchable spring+damper, cord, pivot, or weld.",
    notes: [
      {
        title: "Sleep against a stop",
        body: "Leave Rail drive pushing into Stop R until the bench reports At rest, then click Shift stop. The retained Rapier drive wakes and carries the carriage to the new stop.",
      },
      {
        title: "Live coupler switching",
        body: "Switch among Spring + damper, Cord, Pivot, Weld and Uncoupled without resetting the world, or retune spring stiffness and damping while the bob swings.",
      },
      {
        title: "Direct pointer grab",
        body: "Grab and drag either Carriage or Bob directly on the RichJS strip or React panel to feel the rail constraint and active coupler pull back.",
      },
    ],
    knobs: [
      {
        kind: "slider",
        id: "rail-drive",
        label: "Rail drive",
        min: -40,
        max: 40,
        step: 2,
        read: () => state.driveMn,
        format: (v) => `${v >= 0 ? "+" : ""}${v} mN`,
        write: (v) => runInAction(() => void (state.driveMn = v)),
      },
      {
        kind: "choice",
        id: "coupler-kind",
        label: "Coupler",
        options: couplerChoices,
        read: () => state.coupler,
        write: (v) =>
          runInAction(() => void (state.coupler = v as CouplerKind)),
      },
      {
        kind: "slider",
        id: "spring-stiffness",
        label: "Spring stiffness",
        min: 0.6,
        max: 6.0,
        step: 0.2,
        read: () => state.stiffness,
        format: (v) => `${v.toFixed(1)} N/m`,
        write: (v) => runInAction(() => void (state.stiffness = v)),
      },
      {
        kind: "slider",
        id: "spring-damping",
        label: "Damper",
        min: 0.01,
        max: 0.15,
        step: 0.01,
        read: () => state.damping,
        format: (v) => `${v.toFixed(2)} N·s/m`,
        write: (v) => runInAction(() => void (state.damping = v)),
      },
    ],
    subscribeKnobs: (listener) =>
      subscribeReadings([driveN, coupler, stiffness, damping], listener),
    mountRevision: () => "joints",
    mountBench: bindBench<Key>((onError) => {
      const kicks = events<Impulse>();
      const cLeft = { key: "carriage" as const, at: point(0.15, 0.85) };
      const cMid = { key: "carriage" as const, at: point(0.5, 0.85) };
      const cRight = { key: "carriage" as const, at: point(0.85, 0.85) };
      const bLeft = { key: "bob" as const, at: point(0.15, 0.15) };
      const bMid = { key: "bob" as const, at: point(0.5, 0.15) };
      const bRight = { key: "bob" as const, at: point(0.85, 0.15) };
      const bBottomLeft = { key: "bob" as const, at: point(0.15, 0.85) };
      const bBottomRight = { key: "bob" as const, at: point(0.85, 0.85) };

      return {
        keys,
        setup(w) {
          w.use(
            hold("leftStop", { speed: 0.35 }),
            solid("leftStop", surface),
            hold("guide", { speed: 0.35 }),
            hold("rightStop", { speed: 0.35 }),
            solid("rightStop", surface),
            drive("carriage", { x: driveN, y: 0 }),
            rail(
              { key: "guide", at: point(0.5, 0.5) },
              { key: "carriage", at: point(0.5, 0.5) },
              { axis: "x" },
            ),
            solid("carriage", surface),
            grab("carriage"),
            grab("bob"),
            kick("bob", kicks),
          );
          // [LAW:types-are-the-program] Pair bob's drive with its coupler in one
          // selector so uncoupling seats bob cleanly rather than dropping forever.
          w.select(coupler, (kind): ReadonlyArray<Rule<Key>> => {
            switch (kind) {
              case "spring":
                return [
                  free("bob"),
                  spring(cLeft, bLeft, { stiffness, damping, length: 0.03 }),
                  spring(cRight, bRight, { stiffness, damping, length: 0.03 }),
                  damper(cLeft, bRight, { damping }),
                  damper(cRight, bLeft, { damping }),
                ];
              case "cord":
                return [
                  free("bob"),
                  cord(cLeft, bLeft, { length: 0.042 }),
                  cord(cRight, bRight, { length: 0.042 }),
                  damper(cLeft, bRight, { damping }),
                  damper(cRight, bLeft, { damping }),
                ];
              case "pivot":
                return [
                  free("bob"),
                  pivot(cMid, bMid),
                  damper(cLeft, bBottomRight, { damping }),
                  damper(cRight, bBottomLeft, { damping }),
                ];
              case "weld":
                return [free("bob"), weld(cMid, bMid)];
              case "none":
                return [follow("bob")];
            }
          });
        },
        connect(world, syncLayout, notify) {
          let stopShifted = false;
          let leftShifted = false;
          let pulses = 0;
          const gen = {
            leftStop: 0,
            guide: 0,
            carriage: 0,
            rightStop: 0,
            bob: 0,
          };
          let lastFrame: Frame<Key> | null = null;
          let totalDriveWork = 0;
          let totalDamping = 0;

          function layout(): LayoutSpec<Key> {
            return {
              selection: "joints-bench",
              separator: "plain",
              rows: [
                [
                  {
                    key: "leftStop",
                    label: leftShifted ? "<< Stop L" : "Stop L",
                    color: palette.sky,
                    columns: 11,
                    offsetColumns: leftShifted ? 0 : 2,
                    generation: gen.leftStop,
                    pressed: leftShifted,
                  },
                  {
                    key: "guide",
                    label: "-- Rail --",
                    color: palette.lilac,
                    columns: 12,
                    offsetColumns: leftShifted ? 3 : 1,
                    generation: gen.guide,
                  },
                  {
                    key: "carriage",
                    label: "Carriage",
                    color: palette.mint,
                    columns: 10,
                    generation: gen.carriage,
                  },
                  {
                    key: "rightStop",
                    label: stopShifted ? "Stop R >>" : "Stop R",
                    color: palette.peach,
                    columns: 11,
                    offsetColumns: stopShifted ? 6 : 2,
                    generation: gen.rightStop,
                    pressed: stopShifted,
                  },
                ],
                [],
                [
                  {
                    key: "bob",
                    label: "Bob",
                    color: palette.rose,
                    columns: 8,
                    offsetColumns: 26,
                    generation: gen.bob,
                  },
                ],
              ],
            };
          }

          function pushLayout() {
            syncLayout(layout());
            notify();
          }

          function toggleRightStop() {
            stopShifted = !stopShifted;
            gen.rightStop++;
            pushLayout();
          }

          function toggleLeftStop() {
            leftShifted = !leftShifted;
            gen.leftStop++;
            pushLayout();
          }

          function pulseBob() {
            try {
              const mass = lastFrame
                ? (pieceByKey(lastFrame, "bob")?.mass ?? 0.003)
                : 0.003;
              kicks.emit(impulse(0.65 * mass, -0.35 * mass));
              pulses++;
              notify();
            } catch (error) {
              onError(error);
            }
          }

          function nudgeCarriage() {
            try {
              const mass = lastFrame
                ? (pieceByKey(lastFrame, "carriage")?.mass ?? 0.004)
                : 0.004;
              world.impulse(
                "carriage",
                point(0.5, 0.5),
                impulse((state.driveMn >= 0 ? -0.7 : 0.7) * mass, 0),
              );
              notify();
            } catch (error) {
              onError(error);
            }
          }

          syncLayout(layout());

          return {
            activate(key) {
              if (key === "rightStop") toggleRightStop();
              else if (key === "leftStop") toggleLeftStop();
              else if (key === "carriage" || key === "guide") nudgeCarriage();
              else pulseBob();
            },
            onFrame(frame) {
              lastFrame = frame;
              totalDriveWork += frame.driveWork;
              totalDamping += frame.dampingLoss;
            },
            snapshot() {
              const carriage = lastFrame
                ? pieceByKey(lastFrame, "carriage")
                : undefined;
              const bob = lastFrame ? pieceByKey(lastFrame, "bob") : undefined;
              const carriageX = carriage
                ? `${(carriage.centre[0] * 1000).toFixed(1)} px`
                : "—";
              const carriageV = carriage
                ? `${carriage.velocity[0].toFixed(2)} m/s`
                : "—";
              const bobAngle = bob
                ? `${((bob.angle * 180) / Math.PI).toFixed(1)}°`
                : "—";
              return {
                status: `Coupler: ${couplerChoices.find((c) => c.value === state.coupler)!.label} · Stop R ${stopShifted ? "shifted" : "home"} · ${pulses} kick${pulses === 1 ? "" : "s"}`,
                actions: [
                  {
                    id: "kick-bob",
                    label: "Kick bob",
                    tone: "accent",
                    run: pulseBob,
                  },
                  {
                    id: "shift-stop",
                    label: stopShifted ? "Return Stop R" : "Shift Stop R",
                    pressed: stopShifted,
                    run: toggleRightStop,
                  },
                  {
                    id: "shift-left-stop",
                    label: leftShifted ? "Return Stop L" : "Shift Stop L",
                    pressed: leftShifted,
                    run: toggleLeftStop,
                  },
                  {
                    id: "nudge-carriage",
                    label: "Kick carriage",
                    run: nudgeCarriage,
                  },
                ],
                metrics: [
                  { label: "Carriage X", value: carriageX },
                  { label: "Carriage speed", value: carriageV },
                  { label: "Bob angle", value: bobAngle },
                  {
                    label: "Drive work",
                    value: `${(totalDriveWork * 1e6).toFixed(0)} µJ`,
                  },
                  {
                    label: "Damper loss",
                    value: `${(totalDamping * 1e6).toFixed(0)} µJ`,
                  },
                ],
              };
            },
            dispose() {},
          };
        },
      };
    }),
  };
}

type CutPreset = "two" | "three" | "whole";
const cutPresets: Record<CutPreset, readonly number[]> = {
  two: [0.45],
  three: [0.35, 0.7],
  whole: [],
};
const cutChoices: ReadonlyArray<{ value: CutPreset; label: string }> = [
  { value: "two", label: "2 pieces (0.45)" },
  { value: "three", label: "3 pieces (0.35, 0.70)" },
  { value: "whole", label: "Whole sheet" },
];

function createImpactsScene(): SceneRuntime {
  type Key = "hammer" | "target" | "gate";
  const keys: readonly Key[] = ["hammer", "target", "gate"];
  const state = observable({
    cutPreset: "two" as CutPreset,
    strikeSpeed: 0.9,
    gateSpeed: 0.4,
  });
  const strikeSpeed = observe(() => state.strikeSpeed);
  const gateSpeed = observe(() => state.gateSpeed);
  const surface = { friction: 0.22, restitution: 0.2 };

  return {
    id: "impacts",
    eyebrow: "Scene 03 · Cut pieces, mass transfer, history & forks",
    title: "Cuts, mass & 250 ms forecast",
    hasForecast: true,
    summary:
      "Cut Powerline and React controls split into independent rigid pieces with single-collider mass and contact, exchange mass and momentum, rewind recorded commits, restore checkpoints, and forecast collisions.",
    notes: [
      {
        title: "Centre vs corner strike",
        body: "Launch hammer drives Hammer horizontally into Target’s cut pieces and Gate. Spin corner strikes Target’s right piece off-centre to test cut and notched rotational inertia.",
      },
      {
        title: "Mass transfer & reflow",
        body: "Load +50% mass and Shed 30% mass commit material transfers with momentum conservation and inelastic mixing heat. Widen target triggers live layout reflow.",
      },
      {
        title: "Undo, checkpoints & forks",
        body: "Every strike and mass transfer records an undoable commit. Save/Restore checkpoint captures an exact solver snapshot, and Compare 250 ms forks two futures.",
      },
    ],
    knobs: [
      {
        kind: "choice",
        id: "cut-preset",
        label: "Target cuts",
        options: cutChoices,
        read: () => state.cutPreset,
        write: (v) =>
          runInAction(() => void (state.cutPreset = v as CutPreset)),
        remount: true,
      },
      {
        kind: "slider",
        id: "strike-speed",
        label: "Launch speed",
        min: 0.3,
        max: 1.8,
        step: 0.1,
        read: () => state.strikeSpeed,
        format: (v) => `${v.toFixed(1)} m/s`,
        write: (v) => runInAction(() => void (state.strikeSpeed = v)),
      },
      {
        kind: "slider",
        id: "gate-speed",
        label: "Gate speed",
        min: 0.1,
        max: 1.2,
        step: 0.1,
        read: () => state.gateSpeed,
        format: (v) => `${v.toFixed(1)} m/s`,
        write: (v) => runInAction(() => void (state.gateSpeed = v)),
      },
    ],
    subscribeKnobs: (listener) =>
      subscribeReadings([strikeSpeed, gateSpeed], listener),
    // [LAW:one-source-of-truth] Cuts belong to admitted material; remounting on
    // preset change admits a fresh sheet instead of mutating live cuts.
    mountRevision: () => `impacts:${state.cutPreset}`,
    mountBench: bindBench<Key>((onError) => {
      const cuts = cutPresets[state.cutPreset];
      return {
        keys,
        setup(w) {
          w.use(
            follow("hammer"),
            solid("hammer", surface),
            grab("hammer"),
            follow("target"),
            solid("target", surface),
            grab("target"),
            material("target", { density: 1.4, cuts }),
            hold("gate", { speed: gateSpeed }),
            solid("gate", surface),
          );
        },
        connect(world, syncLayout, notify) {
          let history: Recording | null = null;
          let savedCheckpoint: Checkpoint<Key> | null = null;
          let wide = false;
          let gateClosed = false;
          let note = "Ready";
          const gen = { hammer: 0, target: 0, gate: 0 };
          let lastFrame: Frame<Key> | null = null;
          let lastExchange: Exchange<Key> | null = null;
          let forecast: ForecastTraces | undefined;
          let seededForecast = false;

          function layout(): LayoutSpec<Key> {
            return {
              selection: "impacts-bench",
              separator: "powerline",
              rows: [
                [
                  {
                    key: "hammer",
                    label: "Hammer",
                    color: palette.mint,
                    columns: 9,
                    generation: gen.hammer,
                  },
                  {
                    key: "target",
                    label: wide ? "Target Wide" : "Target",
                    color: palette.lilac,
                    columns: wide ? 15 : 10,
                    generation: gen.target,
                    pressed: wide,
                  },
                  {
                    key: "gate",
                    label: gateClosed ? "Gate Closed" : "Gate Open",
                    color: palette.peach,
                    columns: 13,
                    offsetColumns: gateClosed ? 0 : 4,
                    generation: gen.gate,
                    pressed: gateClosed,
                  },
                ],
              ],
            };
          }

          function launchOp(sample: Observation<Key>): Operation<Key> {
            const mass = pieceByKey(sample, "hammer")?.mass ?? 0.004;
            return strike(
              "hammer",
              point(0.5, 0.5),
              impulse(state.strikeSpeed * mass, 0),
            );
          }

          function compareNow() {
            if (!lastFrame) return;
            const snap = world.checkpoint();
            try {
              const traces = sampleForecast(
                snap,
                "target",
                launchOp(lastFrame),
              );
              forecast = {
                caption: "Target travel · Next 250 ms",
                activeLabel: "Launch",
                baselineLabel: "Hold",
                active: traces.active,
                baseline: traces.baseline,
              };
              notify();
            } catch (error) {
              onError(error);
            } finally {
              snap.dispose();
            }
          }

          function commitEdit(
            label: string,
            build: (obs: Frame<Key>) => Operation<Key>,
          ) {
            if (!lastFrame) return;
            try {
              const frame = lastFrame;
              world.batch(() => {
                if (label === "Launched hammer") compareNow();
                world.commit(build(frame));
              });
              note = label;
              notify();
            } catch (error) {
              onError(error);
            }
          }

          function launchHammer() {
            commitEdit("Launched hammer", (frame) => launchOp(frame));
          }

          function spinCorner() {
            commitEdit("Spun corner", (frame) => {
              const parts = piecesByKey(frame, "target");
              const mass = parts.reduce((s, p) => s + p.mass, 0) || 0.005;
              const speed = state.strikeSpeed;
              return strike(
                "target",
                point(0.86, 0.14),
                impulse(0.55 * speed * mass, -0.35 * speed * mass),
              );
            });
          }

          function addMass() {
            commitEdit("Loaded +50% mass", (frame) => {
              const mass =
                piecesByKey(frame, "target").reduce((s, p) => s + p.mass, 0) ||
                0.005;
              return transfer("target", {
                add: {
                  from: "hopper",
                  mass: 0.5 * mass,
                  velocity: [0.35, 0],
                },
              });
            });
          }

          function shedMass() {
            commitEdit("Shed 30% mass", (frame) => {
              const mass =
                piecesByKey(frame, "target").reduce((s, p) => s + p.mass, 0) ||
                0.005;
              return transfer("target", {
                remove: {
                  to: "chute",
                  mass: 0.3 * mass,
                },
              });
            });
          }

          function runUndo() {
            if (!history) return;
            try {
              history.undo();
              note = "Undid last commit";
              notify();
            } catch (error) {
              if (error instanceof MotionError) {
                note = `Undo unavailable · ${error.message}`;
                notify();
              } else onError(error);
            }
          }

          function runRedo() {
            if (!history) return;
            try {
              history.redo();
              note = "Redid commit";
              notify();
            } catch (error) {
              if (error instanceof MotionError) {
                note = `Redo unavailable · ${error.message}`;
                notify();
              } else onError(error);
            }
          }

          function saveCheckpoint() {
            try {
              savedCheckpoint?.dispose();
              savedCheckpoint = world.checkpoint();
              note = "Checkpoint saved";
              notify();
            } catch (error) {
              onError(error);
            }
          }

          function restoreCheckpoint() {
            if (!savedCheckpoint) return;
            try {
              world.restore(savedCheckpoint);
              note = "Checkpoint restored";
              notify();
            } catch (error) {
              if (error instanceof MotionError) {
                note = `Restore unavailable · ${error.message}`;
                notify();
              } else onError(error);
            }
          }

          function toggleWide() {
            wide = !wide;
            gen.target++;
            note = wide ? "Widened target" : "Standard target";
            syncLayout(layout());
            notify();
          }

          function toggleGate() {
            gateClosed = !gateClosed;
            gen.gate++;
            note = gateClosed ? "Gate closed" : "Gate open";
            syncLayout(layout());
            notify();
          }

          syncLayout(layout());

          return {
            activate(key) {
              if (key === "hammer") launchHammer();
              else if (key === "target") spinCorner();
              else toggleGate();
            },
            onFrame(frame) {
              lastFrame = frame;
              // [LAW:no-ambient-temporal-coupling] Begin recording once the
              // world has accepted its initial layout frame.
              if (!history) history = world.record({ limit: 8 });
              const latest = frame.exchanges.at(-1);
              if (latest) lastExchange = latest;
              if (!seededForecast) {
                seededForecast = true;
                compareNow();
              }
            },
            snapshot() {
              const targetParts = lastFrame
                ? piecesByKey(lastFrame, "target")
                : [];
              const totalMassG =
                targetParts.reduce((s, p) => s + p.mass, 0) * 1000;
              const maxSpin = targetParts.reduce(
                (m, p) => Math.max(m, Math.abs(p.spin)),
                0,
              );
              const exchangeSummary = lastExchange
                ? lastExchange.incoming
                  ? `+${(lastExchange.incoming.mass * 1000).toFixed(2)} g (${(lastExchange.heat * 1e6).toFixed(1)} µJ heat)`
                  : lastExchange.outgoing
                    ? `−${(lastExchange.outgoing.mass * 1000).toFixed(2)} g`
                    : `refit (${(lastExchange.work * 1e6).toFixed(1)} µJ)`
                : "none";
              return {
                status: `${note} · ${targetParts.length || cuts.length + 1} piece${(targetParts.length || cuts.length + 1) === 1 ? "" : "s"} · Gate ${gateClosed ? "closed" : "open"}`,
                actions: [
                  {
                    id: "launch-hammer",
                    label: "Launch hammer",
                    tone: "accent",
                    run: launchHammer,
                  },
                  {
                    id: "spin-corner",
                    label: "Spin corner",
                    run: spinCorner,
                  },
                  {
                    id: "add-mass",
                    label: "Load +50% mass",
                    run: addMass,
                  },
                  {
                    id: "shed-mass",
                    label: "Shed 30% mass",
                    run: shedMass,
                  },
                  {
                    id: "widen-target",
                    label: wide ? "Narrow target" : "Widen target",
                    pressed: wide,
                    run: toggleWide,
                  },
                  {
                    id: "toggle-gate",
                    label: gateClosed ? "Open gate" : "Close gate",
                    pressed: gateClosed,
                    run: toggleGate,
                  },
                  {
                    id: "undo",
                    label: "Undo",
                    disabled: !history?.canUndo,
                    run: runUndo,
                  },
                  {
                    id: "redo",
                    label: "Redo",
                    disabled: !history?.canRedo,
                    run: runRedo,
                  },
                  {
                    id: "save-checkpoint",
                    label: "Save checkpoint",
                    run: saveCheckpoint,
                  },
                  {
                    id: "restore-checkpoint",
                    label: "Restore",
                    disabled: !savedCheckpoint,
                    run: restoreCheckpoint,
                  },
                  {
                    id: "compare",
                    label: "Compare 250 ms",
                    disabled: !lastFrame,
                    run: compareNow,
                  },
                ],
                metrics: [
                  {
                    label: "Target pieces",
                    value: String(targetParts.length || cuts.length + 1),
                  },
                  {
                    label: "Target mass",
                    value: targetParts.length
                      ? `${totalMassG.toFixed(2)} g`
                      : "—",
                  },
                  {
                    label: "Peak spin",
                    value: targetParts.length
                      ? `${maxSpin.toFixed(2)} rad/s`
                      : "—",
                  },
                  { label: "Last exchange", value: exchangeSummary },
                ],
                forecast,
              };
            },
            dispose() {
              savedCheckpoint?.dispose();
              savedCheckpoint = null;
              history?.dispose();
            },
          };
        },
      };
    }),
  };
}

function createThermalScene(): SceneRuntime {
  type Key = "matte" | "hammer" | "polished";
  const keys: readonly Key[] = ["matte", "hammer", "polished"];
  function fitted(frame: Frame<Key>) {
    const left = pieceByKey(frame, "matte");
    const right = pieceByKey(frame, "polished");
    const hammer = pieceByKey(frame, "hammer");
    if (
      left?.status === "fitted" &&
      right?.status === "fitted" &&
      hammer?.status === "fitted"
    )
      return { frame, left, right, hammer };
    return undefined;
  }
  const state = observable({
    ambientKelvin: 300,
    convection: 40,
  });
  const ambientReading = observe(() => state.ambientKelvin);
  const convectionReading = observe(() => state.convection);
  const surface = { friction: 0.3, restitution: 0 };
  const plate = {
    specificHeat: 130,
    kelvin: 680,
    convection: convectionReading,
  };

  return {
    id: "thermal",
    eyebrow: "Scene 04 · Radiation, convection & impact heat",
    title: "Cooling two surface finishes",
    hasForecast: false,
    summary:
      "Heat both plates to 760 K. Which finish holds its heat longer? Compare the temperatures below each row, then turn convection down to zero and repeat to isolate radiation.",
    notes: [
      {
        title: "Same heat pulse, different finishes",
        body: "Both plates start at the same temperature and cool independently. The matte surface has an emissivity of 0.9 and the polished surface 0.05. Each loses heat by radiation and convection to the surroundings.",
      },
      {
        title: "Impact heat",
        body: "Drag the hammer or strike the polished plate. The mechanical heat reading tracks how much energy from motion becomes heat. The plates keep cooling after the hammer stops.",
      },
      {
        title: "A batch of hot samples",
        body: "Deposit 24 samples between 880 and 1,000 K and track their mean temperature. Undo removes the last batch or reverses the last pulse or strike.",
      },
    ],
    knobs: [
      {
        kind: "slider",
        id: "ambient-kelvin",
        label: "Ambient",
        min: 280,
        max: 420,
        step: 5,
        read: () => state.ambientKelvin,
        format: (v) => `${v.toFixed(0)} K`,
        write: (v) => runInAction(() => void (state.ambientKelvin = v)),
      },
      {
        kind: "slider",
        id: "surface-convection",
        label: "Convection",
        min: 0,
        max: 240,
        step: 10,
        read: () => state.convection,
        format: (v) => `${v.toFixed(0)} W/m²K`,
        write: (v) => runInAction(() => void (state.convection = v)),
      },
    ],
    subscribeKnobs: (listener) =>
      subscribeReadings([ambientReading, convectionReading], listener),
    mountRevision: () => "thermal",
    mountBench: bindBench<Key>((onError) => {
      const sparks = population({ mass: 1.5e-6, area: 1.4e-6 });
      return {
        keys,
        setup(w) {
          w.use(
            environment({ kelvin: ambientReading }),
            sparks,
            thermal(sparks, {
              specificHeat: 130,
              convection: convectionReading,
              emissivity: 0.85,
            }),
            hold("matte"),
            solid("matte", surface),
            thermal("matte", { ...plate, emissivity: 0.9 }),
            follow("hammer"),
            grab("hammer"),
            solid("hammer", surface),
            thermal("hammer", { ...plate, kelvin: 300, emissivity: 0.75 }),
            hold("polished"),
            solid("polished", surface),
            thermal("polished", { ...plate, emissivity: 0.05 }),
          );
        },
        connect(world, syncLayout, notify) {
          let history: Recording | null = null;
          let note = "Cooling from 680 K";
          let targets: ReturnType<typeof fitted>;
          let radiatedJ = 0;
          let convertedJ = 0;

          syncLayout({
            selection: "thermal-bench",
            separator: "powerline",
            rows: [
              [
                {
                  key: "matte",
                  label: "Matte",
                  color: palette.peach,
                  columns: 10,
                  generation: 0,
                },
                {
                  key: "hammer",
                  label: "Hammer",
                  color: palette.lilac,
                  columns: 10,
                  offsetColumns: 1,
                  generation: 0,
                },
                {
                  // [LAW:verifiable-goals] Strike in contact. Across a gap
                  // Rapier can arrest the hammer with a predictive impulse,
                  // which correctly transfers no contact heat.
                  key: "polished",
                  label: "Polished",
                  color: palette.mint,
                  columns: 10,
                  generation: 0,
                },
              ],
            ],
          });

          function pulseHeat() {
            if (!targets) return;
            try {
              world.commit(
                heat("matte", { kelvin: 760, from: "torch" }),
                heat("polished", { kelvin: 760, from: "torch" }),
              );
              note = "Heated both plates to 760 K";
              notify();
            } catch (error) {
              onError(error);
            }
          }

          function dropSamples() {
            if (!targets) return;
            try {
              const { left, right } = targets;
              const [cx, cy] = left.centre;
              const [bx] = right.centre;
              const batch = Array.from({ length: 24 }, (_, i) => ({
                at: [
                  cx + ((bx - cx) * (i % 12)) / 11,
                  cy + (i < 12 ? -0.003 : 0.003),
                ] as const,
                kelvin: 880 + (i % 4) * 40,
              }));
              world.commit(deposit(sparks, batch, { from: "crucible" }));
              note = "Deposited 24 hot samples";
              notify();
            } catch (error) {
              onError(error);
            }
          }

          function strikePlate() {
            if (!targets) return;
            try {
              const { hammer } = targets;
              world.commit(
                strike(
                  "hammer",
                  point(0.5, 0.5),
                  impulse(1.6 * hammer.mass, 0),
                ),
              );
              note = "Struck the polished plate";
              notify();
            } catch (error) {
              onError(error);
            }
          }

          function runUndo() {
            if (!history) return;
            try {
              history.undo();
              radiatedJ = convertedJ = 0;
              note = "Undid the last edit and restarted heat totals";
              notify();
            } catch (error) {
              onError(error);
            }
          }

          return {
            activate(key) {
              if (key === "hammer") strikePlate();
              else pulseHeat();
            },
            onFrame(frame) {
              targets = fitted(frame);
              if (targets && !history) {
                try {
                  history = world.record({ limit: 12 });
                } catch (error) {
                  onError(error);
                }
              }
              radiatedJ += frame.thermal.emittedJoules;
              convertedJ += frame.thermal.convertedJoules;
            },
            snapshot(): BenchSnapshot {
              const lastFrame = targets?.frame;
              const findK = (k: Key) =>
                lastFrame?.thermal.bodies.find((b) => b.key === k)?.kelvin;
              const matte = findK("matte");
              const polished = findK("polished");
              const pop = lastFrame ? samples(lastFrame, sparks) : undefined;
              const meanSampleK =
                pop && pop.count > 0
                  ? pop.kelvin.reduce((a, b) => a + b, 0) / pop.count
                  : undefined;
              return {
                status: `${note} · ambient ${state.ambientKelvin} K`,
                actions: [
                  {
                    id: "pulse-heat",
                    label: "Heat both to 760 K",
                    tone: "accent",
                    disabled: !lastFrame,
                    run: pulseHeat,
                  },
                  {
                    id: "drop-samples",
                    label: "Deposit 24 samples",
                    disabled: !lastFrame,
                    run: dropSamples,
                  },
                  {
                    id: "strike-plate",
                    label: "Strike polished plate",
                    disabled: !lastFrame,
                    run: strikePlate,
                  },
                  {
                    id: "undo",
                    label: "Undo",
                    disabled: !history?.canUndo,
                    run: runUndo,
                  },
                ],
                metrics: [
                  {
                    label: "Matte / Polished",
                    value:
                      matte !== undefined && polished !== undefined
                        ? `${matte.toFixed(1)} K / ${polished.toFixed(1)} K`
                        : "—",
                  },
                  {
                    label: "Samples",
                    value:
                      pop && pop.count > 0 && meanSampleK !== undefined
                        ? `${pop.count} @ ${meanSampleK.toFixed(1)} K`
                        : "0",
                  },
                  {
                    label: "Net radiation",
                    value: `${(radiatedJ * 1000).toFixed(2)} mJ`,
                  },
                  {
                    label: "Mechanical heat",
                    value: `${(convertedJ * 1000).toFixed(3)} mJ`,
                  },
                ],
              };
            },
            dispose() {
              history?.dispose();
            },
          };
        },
      };
    }),
  };
}

function createFractureScene(): SceneRuntime {
  const contactModes = [
    { value: "scene", label: "Scene only" },
    { value: "all", label: "Scene + fragments" },
  ] as const;
  let fragmentContacts: (typeof contactModes)[number]["value"] = "scene";
  const heatModes = [
    { value: "off", label: "Fracture only" },
    { value: "cooling", label: "Individual cooling" },
    { value: "hot", label: "White-hot strike" },
  ] as const;
  let heatMode: (typeof heatModes)[number]["value"] = "cooling";
  const state = observable({
    strengthKpa: 28,
    toughness: 0.45,
    strikeImpulseMNs: 46,
    candela: 0,
  });
  const strengthReading = observe(() => state.strengthKpa * 1000);
  const toughnessReading = observe(() => state.toughness);
  const lampPower = observe(() => state.candela);

  const knobs: readonly SceneKnob[] = [
    {
      kind: "slider",
      id: "fracture-strength",
      label: "Strength",
      min: 12,
      max: 240,
      step: 4,
      read: () => state.strengthKpa,
      format: (v) => `${v} kPa`,
      write: (v) =>
        runInAction(() => {
          state.strengthKpa = v;
        }),
    },
    {
      kind: "slider",
      id: "fracture-toughness",
      label: "Toughness",
      min: 0.15,
      max: 8,
      step: 0.15,
      read: () => state.toughness,
      format: (v) => `${v.toFixed(2)} J/m²`,
      write: (v) =>
        runInAction(() => {
          state.toughness = v;
        }),
    },
    {
      kind: "slider",
      id: "fracture-impulse",
      label: "Strike impulse",
      min: 10,
      max: 70,
      step: 2,
      read: () => state.strikeImpulseMNs,
      format: (v) => `${v} mN·s`,
      write: (v) =>
        runInAction(() => {
          state.strikeImpulseMNs = v;
        }),
    },
    {
      kind: "slider",
      id: "fracture-lamp",
      label: "Anvil lamp",
      min: 0,
      max: 0.12,
      step: 0.005,
      read: () => state.candela,
      format: (v) => `${v.toFixed(3)} cd`,
      write: (v) =>
        runInAction(() => {
          state.candela = v;
        }),
    },
    {
      kind: "choice",
      id: "fracture-contacts",
      label: "Fragment collisions",
      options: contactModes,
      read: () => fragmentContacts,
      write: (value) => {
        const mode = contactModes.find((option) => option.value === value);
        if (mode) fragmentContacts = mode.value;
      },
      remount: true,
    },
    {
      kind: "choice",
      id: "fracture-heat",
      label: "Heat model",
      options: heatModes,
      read: () => heatMode,
      write: (value) => {
        const mode = heatModes.find((option) => option.value === value);
        if (mode) heatMode = mode.value;
      },
      remount: true,
    },
  ];

  type Key = "pinL" | "spanA" | "spanB" | "pinR" | "anvil";
  const keys: readonly Key[] = ["pinL", "spanA", "spanB", "pinR", "anvil"];
  const surface = { friction: 0.38, restitution: 0.12 };

  return {
    id: "fracture",
    title: "Progressive Fracture",
    eyebrow: "P09 · Outward Rupture",
    summary:
      "Choose White-hot strike and shatter the row. Watch the light move across the anvil as the chips cool. Turn up the anvil lamp and raise the floor to carry its light with it.",
    notes: [
      {
        title: "Light and heat",
        body: "White-hot strike heats each target to 2,700 K just before impact. The chips keep that heat plus their share of fracture work. The lamp changes the lighting independently. Changing the heat or collision mode resets both scenes.",
      },
      {
        title: "Strength & Griffith Work",
        body: "Below strength or fracture toughness, supports flex elastically with zero mass loss. Past threshold, a cohesive crack front sweeps outward from the strike site.",
      },
      {
        title: "Conservation & Retiring Ink",
        body: "Each split conserves mass, momentum, angular momentum, and single-budget energy across bond damage, heating, and separation while keeping frozen retiring ink.",
      },
    ],
    knobs,
    subscribeKnobs: (listener) =>
      subscribeReadings(
        [strengthReading, toughnessReading, lampPower],
        listener,
      ),
    mountRevision: () => `fracture:${heatMode}:${fragmentContacts}`,
    mountBench: bindBench<Key>((onError) => ({
      keys,
      setup(w) {
        const end = (k: Key, u = 0.5) => ({ key: k, at: point(u, 0.5) });
        w.use(
          environment({ kelvin: 300 }),
          hold("pinL"),
          hold("pinR"),
          free("spanA"),
          grab("spanA"),
          solid("spanA", { ...surface, fragmentContacts }),
          material("spanA", {
            density: 2,
            cuts: [],
            elastic: {
              depth: 0.008,
              modulus: 45_000,
              drag: 4,
              maxStrain: 0.16,
            },
            fracture: {
              strength: strengthReading,
              toughness: toughnessReading,
            },
          }),
          weld(end("pinL"), end("spanA", 0)),
          free("spanB"),
          grab("spanB"),
          solid("spanB", { ...surface, fragmentContacts }),
          material("spanB", {
            density: 2,
            cuts: [],
            elastic: {
              depth: 0.008,
              modulus: 45_000,
              drag: 4,
              maxStrain: 0.16,
            },
            fracture: {
              strength: strengthReading,
              toughness: toughnessReading,
            },
          }),
          weld(end("spanB", 0.98), end("pinR")),
          hold("anvil", { speed: 1.8 }),
          lamp(end("anvil", 0.22), { height: 0.14, candela: lampPower }),
          solid("anvil", surface),
          material("anvil", { density: 4, cuts: [] }),
        );
        if (heatMode === "off") return;
        const debris = {
          specificHeat: 220,
          kelvin: 520,
          convection: 110,
          emissivity: 0.75,
        };
        w.use(
          thermal("spanA", debris),
          thermal("spanB", debris),
          thermal("anvil", { ...debris, kelvin: 300, emissivity: 0.7 }),
        );
      },
      connect(world, syncLayout, notify) {
        let history: Recording | null = null;
        let raisedFloor = false;
        let resetSeq = 0;
        let note = "Ready — strike a span or shatter both simultaneously";
        const gen = { pinL: 0, spanA: 0, spanB: 0, pinR: 0, anvil: 0 };
        let lastFrame: Frame<Key> | null = null;
        let totalCrackM = 0;
        let totalDamageJ = 0;
        let totalFractureHeatJ = 0;

        function layout(): LayoutSpec<Key> {
          return {
            selection: `fracture-bench-${resetSeq}`,
            separator: "powerline",
            rows: [
              [
                {
                  key: "pinL",
                  label: "Pin L",
                  color: palette.sky,
                  columns: 6,
                  generation: gen.pinL,
                },
                {
                  key: "spanA",
                  label: "Span Alpha",
                  color: palette.peach,
                  columns: 12,
                  generation: gen.spanA,
                },
                {
                  key: "spanB",
                  label: "Span Beta",
                  color: palette.rose,
                  columns: 12,
                  generation: gen.spanB,
                },
                {
                  key: "pinR",
                  label: "Pin R",
                  color: palette.sky,
                  columns: 6,
                  generation: gen.pinR,
                },
              ],
              ...(raisedFloor ? [[]] : [[], []]),
              [
                {
                  key: "anvil",
                  label: raisedFloor
                    ? "Anvil Catch Floor (High)"
                    : "Anvil Catch Floor (Low)",
                  color: palette.mint,
                  columns: 38,
                  generation: gen.anvil,
                  pressed: raisedFloor,
                },
              ],
            ],
          };
        }

        const spots = { spanA: 0.5, spanB: 0.78 };
        type Span = keyof typeof spots;
        const strikes = new Map<Span, () => void>();

        // The preset impact points belong to the intact spans. Once a span
        // breaks, even a fitted remnant may have a hole at the strike point.
        function canStrike(target: Span) {
          if (!lastFrame || strikes.has(target)) return false;
          let intact = false;
          for (const p of lastFrame.pieces) {
            if (p.key !== target) continue;
            if (intact || p.status !== "fitted") return false;
            intact = true;
          }
          return intact;
        }

        function launch(
          targets: [Span, ...Span[]],
          message: string,
          first: Operation<Key>,
          ...rest: Operation<Key>[]
        ) {
          if (!targets.every(canStrike)) return;
          const forget = () => {
            for (const key of targets) strikes.delete(key);
          };
          const stop = world.beforeFrame(() => {
            forget();
            try {
              if (heatMode === "hot") {
                const preheat = (key: Span) =>
                  heat(key, { kelvin: 2700, from: "torch" });
                world.commit(
                  preheat(targets[0]),
                  ...targets.slice(1).map(preheat),
                  first,
                  ...rest,
                );
              } else world.commit(first, ...rest);
              note = message;
              notify();
            } catch (error) {
              onError(error);
            }
          });
          const cancel = () => {
            stop();
            forget();
          };
          for (const key of targets) strikes.set(key, cancel);
        }

        function spanStrike(target: Span) {
          return strike(
            target,
            point(spots[target], 0.5),
            impulse(0, state.strikeImpulseMNs / 1000),
          );
        }

        function strikeSpan(target: Span) {
          launch(
            [target],
            `Struck ${target} at u=${spots[target].toFixed(2)} (${state.strikeImpulseMNs} mN·s)`,
            spanStrike(target),
          );
        }

        function rowStrike() {
          const j = state.strikeImpulseMNs / 1000;
          return [
            strike("spanA", point(spots.spanA, 0.5), impulse(-0.12 * j, j)),
            strike("spanB", point(0.65, 0.5), impulse(0.12 * j, j)),
          ] as const;
        }

        // Exercise the supported strike locations during setup. Forks share
        // immutable cuts with the intact sheet, never a pose or an impulse.
        function prepareStrikes() {
          const start = world.checkpoint();
          try {
            const row = start.fork();
            try {
              row.commit(...rowStrike());
              // Include the first contacts with the surviving spans.
              row.advance(4 / 120);
            } finally {
              row.dispose();
            }
            const corner = start.fork();
            try {
              corner.commit(spanStrike("spanB"));
            } finally {
              corner.dispose();
            }
          } finally {
            start.dispose();
          }
        }

        function shatterRow() {
          launch(
            ["spanA", "spanB"],
            "Simultaneous row strike on Span Alpha & Span Beta",
            ...rowStrike(),
          );
        }

        function toggleFloor() {
          raisedFloor = !raisedFloor;
          gen.anvil += 1;
          syncLayout(layout());
          note = raisedFloor ? "Raised Anvil floor" : "Lowered Anvil floor";
          notify();
        }

        function resetSpans() {
          for (const cancel of strikes.values()) cancel();
          lastFrame = null;
          resetSeq += 1;
          totalCrackM = 0;
          totalDamageJ = 0;
          totalFractureHeatJ = 0;
          history?.dispose();
          history = null;
          syncLayout(layout());
          note = "Admitted fresh intact spans";
          notify();
        }

        function runUndo() {
          if (!history) return;
          // The last input may still be waiting for its first frame.
          const pending = Array.from(strikes.values()).at(-1);
          if (pending) {
            pending();
            note = "Cancelled pending strike";
            notify();
            return;
          }
          try {
            history.undo();
            note = "Undid fracture strike";
            notify();
          } catch (error) {
            onError(error);
          }
        }

        syncLayout(layout());

        return {
          activate(key) {
            if (key === "spanA" || key === "spanB") strikeSpan(key);
            else if (key === "anvil") toggleFloor();
          },
          onFrame(frame) {
            lastFrame = frame;
            if (!history) {
              // React can present the empty layout before its child root
              // binds the buttons. Only fitted spans can accept a strike.
              if (!canStrike("spanA") || !canStrike("spanB")) return;
              try {
                history = world.record({ limit: 8 });
                prepareStrikes();
              } catch (error) {
                onError(error);
              }
            }
            for (const f of frame.fractures) {
              totalCrackM += f.crackLength;
              totalDamageJ += f.damageEnergy;
              totalFractureHeatJ += f.heat;
            }
          },
          snapshot(): BenchSnapshot {
            const alpha = canStrike("spanA");
            const beta = canStrike("spanB");
            const detachedCount =
              lastFrame?.pieces.filter((p) => p.status === "detached").length ??
              0;
            const peakK = lastFrame?.thermal.bodies.reduce(
              (m, b) =>
                (b.key === "spanA" || b.key === "spanB") && b.kelvin > m
                  ? b.kelvin
                  : m,
              0,
            );
            const anvilK = lastFrame?.thermal.bodies.find(
              (b) => b.key === "anvil",
            )?.kelvin;
            return {
              status: `${note} · strength ${state.strengthKpa} kPa`,
              actions: [
                {
                  id: "strike-centre",
                  label: "Strike centre",
                  tone: "accent",
                  disabled: !alpha,
                  run: () => strikeSpan("spanA"),
                },
                {
                  id: "strike-offcentre",
                  label: "Strike off-centre",
                  disabled: !beta,
                  run: () => strikeSpan("spanB"),
                },
                {
                  id: "shatter-row",
                  label: "Shatter row",
                  disabled: !alpha || !beta,
                  run: shatterRow,
                },
                {
                  id: "toggle-floor",
                  label: raisedFloor ? "Lower floor" : "Raise floor",
                  pressed: raisedFloor,
                  run: toggleFloor,
                },
                {
                  id: "reset-spans",
                  label: "Fresh spans",
                  run: resetSpans,
                },
                {
                  id: "undo",
                  label: "Undo",
                  disabled: !history?.canUndo,
                  run: runUndo,
                },
              ],
              metrics: [
                {
                  label: "Detached",
                  value: `${detachedCount} pieces`,
                },
                {
                  label: "Crack opened",
                  value: `${(totalCrackM * 1000).toFixed(1)} mm`,
                },
                {
                  label: "Peak / Anvil",
                  value:
                    peakK && anvilK
                      ? `${peakK.toFixed(1)} K / ${anvilK.toFixed(1)} K`
                      : "—",
                },
                {
                  label: "Damage / Heat",
                  value: `${(totalDamageJ * 1000).toFixed(2)} / ${(totalFractureHeatJ * 1000).toFixed(2)} mJ`,
                },
              ],
            };
          },
          dispose() {
            history?.dispose();
          },
        };
      },
    })),
  };
}

export function createScenes(): Readonly<Record<SceneId, SceneRuntime>> {
  return {
    elastic: createElasticScene(),
    joints: createJointsScene(),
    impacts: createImpactsScene(),
    thermal: createThermalScene(),
    fracture: createFractureScene(),
  };
}
