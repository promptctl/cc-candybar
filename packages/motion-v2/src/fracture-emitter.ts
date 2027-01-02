import type { Lifetime, Local, Reading } from "./access.js";
import { finishContribution, skipContribution } from "./contribution.js";
import { useReading, useTime } from "./declaration.js";
import type { Interval } from "./description.js";
import { emitter, type Emitter } from "./emitter.js";
import { flightBursts } from "./flight.js";
import { fractureSampler } from "./fracture-sites.js";
import { captureBurst, type GrainBurst } from "./grain-burst.js";
import { checkBirth, sourceOf } from "./grain-source.js";
import { accepted } from "./input.js";
import type { createTimedWorld } from "./membership.js";
import type { Outcome } from "./outcome.js";
import {
  fractureAt,
  fractureCarrier,
  type AssemblyFrame,
  type FractureRecord,
} from "./rigid.js";
import type { BodyId } from "./roster.js";
import { worldSpray, type CapturedSpray, type Spray } from "./spray.js";

type World<W extends symbol> = Pick<
  ReturnType<typeof createTimedWorld<W>>,
  "edit" | "read" | "inspect"
>;

const finishBurst = () => "finish" as const;
const asBurst = (burst: GrainBurst) => burst;

// [LAW:locality-or-seam] The installed contribution owns its inputs. It
// does not retain the world adapter used to install it.
function fractureSource<W extends symbol, S extends symbol>(
  assembly: Reading<W, AssemblyFrame<S>>,
  carrier: BodyId<S>,
  installed: number,
  count: number,
  spray: CapturedSpray<"world"> | undefined,
) {
  return {
    input: accepted(
      assembly,
      (value) => ({
        record: value[fractureAt](carrier),
        live: value.canReceive(carrier),
      }),
      (a, b) => a.record === b.record && a.live === b.live,
    ),
    request(
      {
        record,
        live,
      }: {
        readonly record: FractureRecord | undefined;
        readonly live: boolean;
      },
      interval: Interval,
    ): GrainBurst | typeof skipContribution | typeof finishContribution {
      if (!record) return live ? skipContribution : finishContribution;
      if (record.tick !== interval.start.value || record.tick <= installed)
        return finishContribution;
      // A support can release already disconnected pieces without opening a wall.
      if (!record.split.division.seams.length) return finishContribution;
      return captureBurst({
        kind: "burst",
        count,
        sites: fractureSampler(record.split, record.metresPerUnit, {
          kind: "shared",
          carrier: record.carrier,
        }),
        ...(spray && { spray }),
      });
    },
  };
}

/** Emit once at the interval after this plate separates. The default launch
 * is the emitter's upward fan, added to the solved carrier's point velocity. */
export function sprayOnBreak<
  W extends symbol,
  P extends symbol,
  S extends symbol,
>(
  world: World<W>,
  grains: Emitter<NoInfer<W>, P>["grains"],
  assembly: Reading<NoInfer<W>, AssemblyFrame<S>>,
  carrier: BodyId<NoInfer<S>>,
  count = 12,
  pattern?: Spray<"world">,
): Outcome<Lifetime<W> | undefined> {
  try {
    if (!Number.isSafeInteger(count) || count < 0)
      throw RangeError("expected a nonnegative whole grain count");
    const spray = pattern === undefined ? undefined : worldSpray(pattern);
    const { state, launches } = grains;
    const paired = emitter(world, [state, launches]);
    if (!paired.accepted) return paired;
    const origin =
      sourceOf(grains, state, launches) ??
      sourceOf(paired.result.grains, state, launches)!;
    const bursts = flightBursts(launches, origin);
    if (!bursts) throw RangeError("expected a live grain flight");
    const installed = world.edit((draft): Array<Local<Lifetime<W>>> => {
      draft[useReading](assembly);
      const reading = world.read(assembly);
      if (!reading.accepted) throw RangeError("expected a live assembly");
      const frame = reading.result;
      // A just-retired carrier can still have an accepted fracture. A new
      // subscription cannot replay it.
      const live = fractureCarrier(frame, carrier);
      if (!live && !frame[fractureAt](carrier))
        throw RangeError("expected a live fracture carrier");
      if (!count || !live) return [];
      const { tick, step } = draft[useTime]();
      checkBirth(origin, tick.value + 1, step);
      const source = fractureSource(
        assembly,
        carrier,
        tick.value,
        count,
        spray,
      );
      return [
        draft.contribute(
          bursts,
          { source: "Fracture spray", decide: finishBurst },
          asBurst,
          [0],
          [source.input],
          source.request,
          captureBurst,
        ),
      ];
    });
    return installed.accepted
      ? { ...installed, result: installed.result[0] }
      : installed;
  } catch (error) {
    const inspection = world.inspect();
    if (!inspection.accepted) return inspection;
    return {
      accepted: false,
      cause: "provider refused",
      target: assembly,
      error,
      revision: inspection.revision,
    };
  }
}
