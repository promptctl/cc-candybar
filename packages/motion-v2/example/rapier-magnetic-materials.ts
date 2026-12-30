import {
  accepted,
  createTimedWorld,
  fixedMoment,
  skipContribution,
  type Advance,
  type InputAt,
  type Quantity,
  type Receiving,
  type Tick,
  type TimedEdit,
} from "@promptctl/candymotion";
import {
  assembly,
  captureLoad,
  type AssemblyInput,
  type Body,
  type BodyId,
} from "@promptctl/candymotion/rapier";
import { counted, nativeCost } from "./rapier-counters.js";
import { result } from "./result.js";

const stage = Symbol("Magnetic materials");
const step = { unit: "simulation ms", value: 100 } as const;
export const fixedSource = "Fixed moment";
export const impulseSource = "Start impulse";

export const gradientAt = (value: number): Quantity<"T/m"> => ({
  unit: "T/m",
  value,
});
const moment = fixedMoment({ unit: "A·m²", value: 5 });
export function captureGradient({
  unit,
  value,
}: Quantity<"T/m">): Quantity<"T/m"> {
  const reading = Object.freeze({ unit, value: value === 0 ? 0 : value });
  moment(reading);
  return reading;
}

export function centreLoad<Unit extends "N" | "N s">(
  id: BodyId,
  unit: Unit,
  value: number,
) {
  return {
    target: { id, accepts: unit },
    at: { frame: { local: id }, x: 0, y: 0 },
    x: { unit, value },
    y: { unit, value: 0 },
  };
}

export interface CentreReceipt {
  readonly source: string;
  readonly value: number;
  readonly unit: "N" | "N s";
  readonly target: BodyId;
  readonly tick: number;
}

export function centreReceipts<W extends symbol>(
  port: Receiving<W, AssemblyInput>,
  members: readonly BodyId[],
) {
  let latest: readonly CentreReceipt[] = [];
  return {
    read: () => latest,
    account(advance: Advance) {
      if (!advance.completed) return advance;
      const tick = advance.tick.value;
      latest = Object.freeze(
        advance.transfers.flatMap((entry) => {
          if (
            entry.kind !== "contribution" ||
            entry.to !== port ||
            entry.interval.end.value !== tick
          )
            return [];
          const amount = entry.amount as AssemblyInput;
          if (!("target" in amount) || !members.includes(amount.target.id))
            return [];
          return [
            Object.freeze({
              source: entry.source,
              value: amount.x.value,
              unit: amount.x.unit,
              target: amount.target.id,
              tick,
            }),
          ];
        }),
      );
      return advance;
    },
  };
}

export function contributeFixed<W extends symbol, Selected>(
  draft: Pick<TimedEdit<W>, "contribute">,
  port: Receiving<W, AssemblyInput>,
  body: BodyId,
  source: string,
  selected: InputAt<W, Selected, "accepted">,
  derivativeAt: (value: Selected, when: Tick) => Quantity<"T/m">,
  law: ReturnType<typeof fixedMoment>,
) {
  return draft.contribute(
    port,
    { source, decide: () => "repeat" },
    (amount: number) => centreLoad(body, "N", amount),
    [0],
    [selected],
    (value, interval) => {
      const force = law(derivativeAt(value, interval.start)).value;
      return force === 0 ? skipContribution : force;
    },
    captureLoad,
  );
}

export function fixedMaterialStudy(fork: Parameters<typeof counted>[0]) {
  const world = createTimedWorld(stage, step);
  const cost = nativeCost();
  const body: Body = {
    id: Symbol("Fixed magnet"),
    x: 0.5,
    y: 0,
    shape: { kind: "box", halfWidth: 1, halfHeight: 0.5 },
    motion: { kind: "dynamic", density: 1 },
  };
  const [state, port, gradient, bias] = result(
    world.edit((draft) => {
      const [state, port] = assembly(
        draft,
        { ...fork, ...counted(fork, () => cost) },
        { gravity: { x: 0, y: 0 }, bodies: [body] },
      );
      return [
        state,
        port,
        draft.install(
          { id: Symbol("Held magnetic derivative"), initial: gradientAt(0.4) },
          captureGradient,
        ),
        draft.install({ id: Symbol("Separate flux bias"), initial: 0 }),
      ] as const;
    }),
  );
  const initial = result(world.read(state));
  const id = initial.member(body.id)!;
  const measure = (value: number) => ({
    gradient: value,
    force: moment(gradientAt(value)).value,
  });
  let reading = measure(result(world.read(gradient)).value);
  const meter = result(
    world.watch(
      [accepted(gradient, (derivative) => derivative.value)],
      measure,
      ({ result: value }) => {
        reading = value;
      },
    ),
  );
  let pose = initial.get(id)!;
  const observed = result(
    world.watch(
      [accepted(state, (frame) => frame.get(id), Object.is)],
      (value) => value,
      ({ result: value }) => {
        if (value) pose = value;
      },
    ),
  );
  let selections = 0;
  let evaluations = 0;
  const [installed] = result(
    world.edit(
      (draft) =>
        [
          contributeFixed(
            draft,
            port,
            id,
            fixedSource,
            accepted(gradient, (reading) => {
              selections++;
              return reading.value;
            }),
            (value) => {
              evaluations++;
              return gradientAt(value);
            },
            moment,
          ),
        ] as const,
    ),
  );

  let motor: typeof installed | undefined = installed;
  const receipts = centreReceipts(port, [id]);

  function advance(ticks = 1) {
    return receipts.account(world.time.advance(ticks));
  }

  return {
    body: id,
    get wake() {
      return world.time.wake;
    },
    read() {
      return {
        tick: world.time.tick.value,
        revision: world.revision,
        steps: cost.steps,
        selections,
        evaluations,
        ...reading,
        x: pose.x,
        vx: pose.vx,
        spin: pose.spin,
        receipts: receipts.read(),
      };
    },
    setGradient: (value: number) => world.set(gradient, gradientAt(value)),
    setBias: (value: number) => world.set(bias, value),
    advance,
    impulseOnce() {
      const { force } = reading;
      const submitted = world.edit((draft) => {
        if (motor) draft.withdraw(motor);
        if (force !== 0)
          draft.submit(
            port,
            impulseSource,
            centreLoad(id, "N s", force * (step.value / 1_000)),
            captureLoad,
          );
      });
      if (!submitted.accepted) return submitted;
      motor = undefined;
      return advance();
    },
    dispose() {
      observed.unsubscribe();
      meter.unsubscribe();
      return world.dispose();
    },
  };
}
