import {
  createTimedWorld,
  firstEncounter,
  type Step,
  type TranslatingBox,
} from "@promptctl/candymotion";
import {
  assemblyWithReception,
  captureLoad,
  captureReception,
  reception,
  type AssemblyFrame,
  type Body,
  type BodyImpulse,
  type loadRapier,
} from "@promptctl/candymotion/rapier";
import { ms } from "./drive.js";
import { result } from "./result.js";

export type PickupTrial = "latch" | "blocker" | "retry" | "free";
const interval: Step = { unit: "simulation ms", value: 100 };

export const halfWidth = 0.1;
export const corridor = { x: -0.3, halfWidth: 0.05, halfHeight: 0.2 };

export function movingPickup(
  fork: Awaited<ReturnType<typeof loadRapier>>,
  trial: PickupTrial,
) {
  const world = createTimedWorld(Symbol("moving pickup trial"), interval);
  const parcel = Symbol("Parcel");
  const pickup = Symbol("Pickup");
  const joint = Symbol("Accepted catch");
  let duration: number | undefined;
  class World extends fork.World {
    static override restoreSnapshot(bytes: Uint8Array) {
      const restored = super.restoreSnapshot(bytes);
      Object.setPrototypeOf(restored, this.prototype);
      return restored;
    }
    override step(...args: Parameters<typeof fork.World.prototype.step>) {
      duration = this.timestep * 1000;
      return super.step(...args);
    }
  }
  function supplied(id: symbol, x: number, xPerSecond: number): TranslatingBox {
    return {
      id,
      at: { frame: "world", x, y: 0 },
      shape: { kind: "box", halfWidth, halfHeight: halfWidth },
      velocity: { frame: "world", xPerSecond, yPerSecond: 0 },
    };
  }
  const a = supplied(parcel, -0.6, 12);
  const b = supplied(pickup, 0, 2);
  function admit(box: TranslatingBox, sensor = false): Body {
    return {
      id: box.id,
      x: box.at.x,
      y: box.at.y,
      shape: box.shape,
      sensor,
      friction: 0,
      motion: { kind: "dynamic", density: 25, vx: box.velocity.xPerSecond },
    };
  }
  const bodies = [admit(a), admit(b, true)];
  if (trial === "blocker")
    bodies.push({
      id: Symbol("Fixed stop"),
      x: corridor.x,
      y: 0,
      friction: 0,
      shape: {
        kind: "box",
        halfWidth: corridor.halfWidth,
        halfHeight: corridor.halfHeight,
      },
      motion: { kind: "fixed" },
    });

  const [state, loads, receptions] = result(
    world.edit((draft) =>
      assemblyWithReception(
        draft,
        { ...fork, World },
        {
          gravity: { x: 0, y: 0 },
          solverIterations: 4,
          bodies,
        },
      ),
    ),
  );
  const frame = () => result(world.read(state));
  const parcelId = frame().member(parcel)!;
  const pickupId = frame().member(pickup)!;
  const ask = reception({
    parcel: parcelId,
    pickup: pickupId,
    action: { kind: "latch", key: joint, contacts: false },
  });
  if (trial !== "free")
    result(
      world.edit((draft) =>
        draft.submit(receptions, "Pickup request", ask, captureReception),
      ),
    );

  const holdUnconnected = [
    {
      role: "pair",
      accepts: (proposed: AssemblyFrame) => !proposed.connection(joint),
    },
  ] as const;
  let hold =
    trial === "retry"
      ? result(world.connect(holdUnconnected, { pair: state }))
      : undefined;

  const estimate = firstEncounter(a, b, interval);
  const forecast = estimate.kind === "entry" ? estimate.time.value : undefined;
  type ReceptionReading = NonNullable<
    ReturnType<ReturnType<typeof frame>["reception"]>
  >;
  let latest:
    | { readonly tick: number; readonly reading: ReceptionReading }
    | undefined;
  let committed: {
    readonly steps: readonly number[];
    readonly transfers: number;
    readonly catches: number;
  } = { steps: [], transfers: 0, catches: 0 };

  // [LAW:effects-at-boundaries] Only a committed interval publishes the grid
  // and evidence shown in the study. Replayed private solver work can't become
  // a physical event in the display.
  function advance() {
    duration = undefined;
    const report = world.time.elapse(
      ms(world.time.backlog > 0 ? 0 : interval.value),
    );
    if (report.accepted) {
      const current = frame().reception(ask);
      if (current) latest = { tick: report.tick.value, reading: current };
      committed = {
        steps:
          current?.steps.map((step) => step.value) ??
          (duration === undefined ? [] : [duration]),
        transfers: report.transfers.length,
        catches: report.transfers.filter(
          (transfer) =>
            transfer.kind === "solved" &&
            transfer.source === "latch" &&
            transfer.amount === current,
        ).length,
      };
    }
    return report;
  }

  function retry() {
    if (!hold || !world.time.backlog)
      throw RangeError("the retry requires a refused pickup");
    const change = hold;
    result(
      world.edit((draft) => {
        draft.withdraw(change);
        draft.submit(
          loads,
          "Brake parcel",
          {
            target: { id: parcelId, accepts: "N s" },
            at: { frame: { local: parcelId }, x: 0, y: 0 },
            x: { unit: "N s", value: -5 },
            y: { unit: "N s", value: 0 },
          } satisfies BodyImpulse,
          captureLoad,
        );
      }),
    );
    hold = undefined;
    return advance();
  }

  function read() {
    const current = frame();
    return {
      parcel: current.get(parcelId)!,
      pickup: current.get(pickupId)!,
      connection: current.connection(joint),
      tick: world.time.tick.value,
      revision: world.revision,
      backlog: world.time.backlog,
      canRetry: !!hold && world.time.backlog > 0,
      latest,
      ...committed,
    };
  }

  function release() {
    const link = frame().connection(joint);
    if (!link) throw RangeError("the pickup has no accepted latch");
    return world.set(state, { kind: "release", id: link.id });
  }

  return {
    forecast,
    advance,
    retry,
    release,
    read,
    dispose: () => world.dispose(),
  };
}
