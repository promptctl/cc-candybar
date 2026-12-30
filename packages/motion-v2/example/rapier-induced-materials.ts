import {
  accepted,
  createTimedWorld,
  fixedMoment,
  inducedMoment,
  sampleField,
  skipContribution,
  type Advance,
  type InputAt,
  type Lifetime,
  type Point,
  type Quantity,
  type Receiving,
  type Tick,
  type TimedEdit,
} from "@promptctl/candymotion";
import {
  assembly,
  captureLoad,
  type AssemblyFrame,
  type AssemblyInput,
  type Body,
  type BodyId,
} from "@promptctl/candymotion/rapier";
import { ms } from "./drive.js";
import { coilField } from "./magnetic-field.js";
import { probePoint, type MagneticField } from "./magnetic-reading.js";
import { counted, nativeCost } from "./rapier-counters.js";
import {
  captureGradient,
  centreLoad,
  contributeFixed,
  fixedSource,
  gradientAt,
} from "./rapier-magnetic-materials.js";
import { result } from "./result.js";

const stage = Symbol("Induced magnetic materials");
const step = { unit: "simulation ms", value: 100 } as const;
const fixed = fixedMoment({ unit: "A·m²", value: 5 });
const induced = inducedMoment({ unit: "A·m²/T", value: 12.5 });
export const inducedSource = "Induced moment";
export const kickSource = "Independent bead kick";

type Start<W extends symbol, T> = InputAt<W, T, "accepted">;
type Probe = Point<"world">;
type Sample<T, Unit extends string> = (
  source: T,
  at: Probe,
  when: Tick,
) => Quantity<Unit>;
interface InducedSamples<Flux, Gradient> {
  readonly flux: Sample<Flux, "T">;
  readonly gradient: Sample<Gradient, "T/m">;
  readonly law: ReturnType<typeof inducedMoment>;
}
const samePoint = (a: Probe | undefined, b: Probe | undefined) =>
  a?.x === b?.x && a?.y === b?.y;

function measure<Flux, Gradient>(
  samples: InducedSamples<Flux, Gradient>,
  at: Probe,
  when: Tick,
  flux: Flux,
  gradient: Gradient,
) {
  const { unit, value } = samples.flux(flux, at, when);
  const force = samples.law(
    { unit, value },
    samples.gradient(gradient, at, when),
  ).value;
  return { flux: value, inducedForce: force };
}

export function contributeInduced<W extends symbol, Flux, Gradient>(
  draft: Pick<TimedEdit<W>, "contribute">,
  port: Receiving<W, AssemblyInput>,
  body: BodyId,
  source: string,
  selected: {
    position: Start<W, Probe | undefined>;
    flux: Start<W, Flux>;
    gradient: Start<W, Gradient>;
  },
  samples: InducedSamples<Flux, Gradient>,
) {
  return draft.contribute(
    port,
    { source, decide: () => "repeat" },
    (amount: number) => centreLoad(body, "N", amount),
    ["position", "flux", "gradient"],
    selected,
    (at, flux, gradient, interval) => {
      if (!at) return skipContribution;
      const { inducedForce: effort } = measure(
        samples,
        at,
        interval.start,
        flux,
        gradient,
      );
      return effort === 0 ? skipContribution : effort;
    },
    captureLoad,
  );
}

const tesla = (value: number): Quantity<"T"> => ({ unit: "T", value });
type Current = -2 | 0 | 2;
function winding(current: Current) {
  return coilField(
    { at: probePoint(0, 0), angle: 0 },
    { unit: "A", value: current },
  );
}
function fluxAt({ coil, bias }: FluxSettings, at: Probe, when: Tick) {
  const reading = sampleField(coil, at, when);
  if (!reading) throw Error("expected a coil sample");
  return tesla(reading.x.value + bias);
}

interface FluxSettings {
  readonly current: Current;
  readonly bias: number;
  readonly coil: MagneticField;
}
function captureFluxSettings({
  current,
  bias,
  coil,
}: FluxSettings): FluxSettings {
  if (!Number.isFinite(bias)) throw RangeError("expected a finite tesla bias");
  return Object.freeze({ current, bias, coil });
}

export function magneticMaterialsStudy(
  fork: Parameters<typeof counted>[0],
  mode: "compare" | "retry" = "compare",
  {
    initialCurrent = 2,
    initialBias = 0,
    reversed = false,
    inertSpeed = 0.2,
    kick = mode === "retry",
  }: {
    initialCurrent?: Current;
    initialBias?: number;
    reversed?: boolean;
    inertSpeed?: number;
    kick?: boolean;
  } = {},
) {
  const world = createTimedWorld(stage, step);
  const cost = nativeCost();
  function material(name: string, y: number, vx = 0): Body {
    return {
      id: Symbol(name),
      x: 0.5,
      y,
      shape: { kind: "box", halfWidth: 1, halfHeight: 0.5 },
      motion: { kind: "dynamic", density: 1, vx },
    };
  }

  const fixedBody = material("Fixed magnet", 0);
  const inducedBody = material("Induced magnet", 3);
  const inertBody = material("Inert bead", 6, inertSpeed);
  const initialFlux = {
    current: initialCurrent,
    bias: initialBias,
    coil: winding(initialCurrent),
  };
  const [state, port, fluxSettings, derivative] = result(
    world.edit((draft) => {
      const [state, port] = assembly(
        draft,
        { ...fork, ...counted(fork, () => cost) },
        {
          gravity: { x: 0, y: 0 },
          bodies: [fixedBody, inducedBody, inertBody],
        },
      );
      return [
        state,
        port,
        draft.install(
          {
            id: Symbol("Flux settings"),
            initial: initialFlux,
          },
          captureFluxSettings,
        ),
        draft.install(
          {
            id: Symbol("Coil derivative"),
            initial: gradientAt(initialCurrent * 0.2),
          },
          captureGradient,
        ),
      ] as const;
    }),
  );
  let frame = result(world.read(state));
  const ids = {
    fixed: frame.member(fixedBody.id)!,
    induced: frame.member(inducedBody.id)!,
    inert: frame.member(inertBody.id)!,
  };
  function probe(value: AssemblyFrame) {
    const pose = value.get(ids.induced);
    return pose && probePoint(pose.x, pose.y);
  }

  const position = accepted(state, probe, samePoint);
  const flux = accepted(
    fluxSettings,
    (value) => value,
    (a, b) => a.coil === b.coil && a.bias === b.bias,
  );
  const gradient = accepted(derivative, (reading) => reading.value);
  const samples = { flux: fluxAt, gradient: gradientAt, law: induced };
  let fixedSelections = 0;
  let fixedEvaluations = 0;
  let inducedEvaluations = 0;
  result(
    world.edit((draft) => {
      function supplyFixed() {
        contributeFixed(
          draft,
          port,
          ids.fixed,
          fixedSource,
          accepted(derivative, (reading) => {
            fixedSelections++;
            return reading.value;
          }),
          (value) => {
            fixedEvaluations++;
            return gradientAt(value);
          },
          fixed,
        );
      }
      function supplyInduced() {
        contributeInduced(
          draft,
          port,
          ids.induced,
          inducedSource,
          { position, flux, gradient },
          {
            ...samples,
            flux: (settings, at, when) => {
              inducedEvaluations++;
              return fluxAt(settings, at, when);
            },
          },
        );
      }
      if (reversed) {
        supplyInduced();
        supplyFixed();
      } else {
        supplyFixed();
        supplyInduced();
      }
      if (kick)
        draft.submit(
          port,
          kickSource,
          centreLoad(ids.inert, "N s", 0.06),
          captureLoad,
        );
    }),
  );

  let fence: Lifetime<typeof stage> | undefined;
  let checkedX: number | undefined;
  if (mode === "retry") {
    fence = result(
      world.connect(
        [
          {
            role: "induced",
            accepts(value: AssemblyFrame) {
              checkedX = value.get(ids.induced)?.x;
              return checkedX !== undefined && checkedX <= 0.52;
            },
          },
        ] as const,
        { induced: state },
      ),
    );
  }

  const motion = result(
    world.watch(
      [accepted(state, (value) => value, Object.is)],
      (value) => value,
      ({ result: value }) => {
        frame = value;
      },
    ),
  );
  let field = initialFlux;
  let fixedMeter = { gradient: 0, fixedForce: 0 };
  let inducedMeter = { flux: 0, inducedForce: 0 };
  let fixedMeasurements = 0;
  let inducedMeasurements = 0;
  const derivativeMeter = result(
    world.watch(
      [gradient],
      (value) => ({
        gradient: value,
        fixedForce: fixed(gradientAt(value)).value,
      }),
      ({ result: value }) => {
        fixedMeasurements++;
        fixedMeter = value;
      },
    ),
  );
  const source = result(
    world.watch(
      [position, flux, gradient],
      (at, field, slope) => ({ at, field, slope }),
      ({ result: { at, field: next, slope }, tick }) => {
        if (!at) return;
        inducedMeter = measure(samples, at, tick, next, slope);
        inducedMeasurements++;
        field = next;
      },
    ),
  );

  let attemptedX: number | undefined;
  let receipts: readonly {
    source: string;
    value: number;
    unit: "N" | "N s";
    target: BodyId;
  }[] = [];

  function account(outcome: Advance) {
    if (!outcome.accepted && outcome.cause === "incompatible endpoint")
      attemptedX = checkedX;
    if (outcome.completed)
      receipts = outcome.transfers.flatMap((entry) => {
        if (entry.kind !== "contribution" || entry.to !== port) return [];
        const amount = entry.amount as AssemblyInput;
        if (!("target" in amount)) return [];
        return [
          {
            source: entry.source,
            value: amount.x.value,
            unit: amount.x.unit,
            target: amount.target.id,
          },
        ];
      });
    return outcome;
  }

  function drive(value: Current) {
    return world.edit((draft) => {
      const next =
        value === field.current
          ? field
          : { ...field, current: value, coil: winding(value) };
      draft.set(fluxSettings, next);
      draft.set(derivative, gradientAt(value * 0.2));
    });
  }
  function setBias(value: number) {
    return world.set(fluxSettings, { ...field, bias: value });
  }

  return {
    ids,
    get wake() {
      return world.time.wake;
    },
    read() {
      return {
        tick: world.time.tick.value,
        revision: world.revision,
        current: field.current,
        bias: field.bias,
        ...fixedMeter,
        ...inducedMeter,
        readerMeasurements: [fixedMeasurements, inducedMeasurements] as const,
        attemptedX,
        fixed: frame.get(ids.fixed)!,
        induced: frame.get(ids.induced)!,
        inert: frame.get(ids.inert)!,
        steps: cost.steps,
        restores: cost.restores,
        owed: world.time.backlog,
        remainder: world.time.remainder.decimal,
        fixedSelections,
        fixedEvaluations,
        inducedEvaluations,
        receipts,
      };
    },
    advance: (ticks = 1) => account(world.time.advance(ticks)),
    reverse: () => drive(field.current === 2 ? -2 : 2),
    setBias,
    turnOff: () => drive(0),
    attempt: () => account(world.time.elapse(ms(205))),
    correctBiasAndRetry() {
      const updated = setBias(-0.5);
      if (!updated.accepted) return updated;
      const retried = account(world.time.elapse(ms(0)));
      if (retried.accepted && fence) {
        const released = world.withdraw(fence);
        if (!released.accepted) return released;
        fence = undefined;
      }
      return retried;
    },
    dispose() {
      motion.unsubscribe();
      derivativeMeter.unsubscribe();
      source.unsubscribe();
      return world.dispose();
    },
  };
}
