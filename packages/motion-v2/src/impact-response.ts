import {
  receivingOwner,
  type Query,
  type Reading,
  type Receiving,
} from "./access.js";
import { useReading, type TimedEdit } from "./declaration.js";
import { inUnit, type Quantity } from "./description.js";
import { skipContribution } from "./contribution.js";
import { captureLayout, type FractureLayout } from "./division.js";
import { impactAt, ratedImpact, type Impact } from "./impact.js";
import { accepted, current } from "./input.js";
import { whole } from "./output.js";
import { captureLoad, separating, type AssemblyInput } from "./point-load.js";
import type { Region } from "./region.js";
import { assemblyLoadPort, type AssemblyFrame } from "./rigid.js";
import type { createTimedWorld } from "./membership.js";
import type { BodyId } from "./roster.js";
import { onCarrier, type Separation } from "./separation.js";
import { ownedOutput } from "./owned-output.js";

export interface ImpactBreak<S extends symbol> {
  readonly hit: Impact;
  readonly split: Separation<S>;
}

export interface ImpactResponse<W extends symbol, S extends symbol> {
  readonly plan: Query<W, ImpactBreak<S> | undefined>;
  readonly withdraw: (draft: Pick<TimedEdit<W>, "withdraw">) => undefined;
}

/** Install a rated response on a live plate. The hit is already applied. */
export function breakOnImpact<W extends symbol, S extends symbol>(
  world: Pick<
    ReturnType<typeof createTimedWorld<W>>,
    "edit" | "read" | "inspect"
  >,
  state: Reading<W, AssemblyFrame>,
  port: Receiving<W, AssemblyInput>,
  id: BodyId,
  region: Region<S>,
  rating: Quantity<"N s">,
  layout?: FractureLayout,
) {
  const frame = world.read(state);
  if (!frame.accepted) return frame;
  const inspection = world.inspect();
  if (!inspection.accepted) return inspection;
  const installed = world.edit((draft) => {
    // [LAW:single-enforcer] Capture may run authored getters that edit the
    // assembly. Require the frame used for admission through publication.
    draft[useReading](state);
    // [LAW:single-enforcer] The receiver must publish the frame containing
    // this live plate. A different inbox cannot execute its separation.
    const owner = receivingOwner(port);
    const paired = inspection.result.work.some(
      (work) =>
        work.kind === "receiver" &&
        work.owner === owner &&
        work.outputs.some((output) => output.target === state),
    );
    if (
      !paired ||
      !region ||
      !assemblyLoadPort(port) ||
      !frame.result.canReceive(id, region)
    )
      throw RangeError("expected the live plate and its assembly receiver");
    return declareImpactBreak(draft, state, port, id, region, rating, layout);
  });
  if (!installed.accepted) return installed;
  const [plan, selection, response, ready] = installed.result;
  return {
    ...installed,
    result: Object.freeze({
      plan,
      withdraw(draft: Pick<TimedEdit<W>, "withdraw">) {
        for (const binding of [response, selection, plan, ready])
          draft.withdraw(binding);
        return undefined;
      },
    }) satisfies ImpactResponse<W, S>,
  };
}

function declareImpactBreak<W extends symbol, S extends symbol>(
  draft: Pick<TimedEdit<W>, "admit" | "bind" | "evolve" | "contribute">,
  state: Reading<W, AssemblyFrame>,
  port: Receiving<W, AssemblyInput>,
  id: BodyId,
  region: Region<S>,
  rating: Quantity<"N s">,
  layout?: FractureLayout,
) {
  const limit = Object.freeze({
    unit: "N s" as const,
    value: inUnit("N s", rating),
  });
  if (limit.value < 0)
    throw RangeError("expected a nonnegative impulse rating");
  const pattern = captureLayout(layout);
  // [LAW:single-enforcer] Inspection can expose the reading's identity.
  // Only this response may publish its pending decision.
  interface Decision {
    readonly plan: ImpactBreak<S> | undefined;
  }
  let decision: Decision = Object.freeze({ plan: undefined });
  const store = ownedOutput(() => decision);
  const ready = draft.admit<Decision>(() => ({
    read: store.read,
    retain: store.retain,
    prepare: store.prepare,
    retire() {},
  }));
  const selection = draft.evolve(
    [whole(ready, Object.is)],
    {
      initial: decision,
      capture: (value) => value,
      evolve(previous, hit: Impact | undefined, interval) {
        const split =
          hit?.interval.end.value === interval.end.value
            ? onCarrier(
                id,
                region,
                impactAt(region.representation, hit.at),
                pattern,
              )
            : undefined;
        // [LAW:one-source-of-truth] Keep the accepted split available after
        // delivery so a caller crossing several intervals can find its pieces.
        const next =
          hit && split
            ? Object.freeze({ plan: Object.freeze({ hit, split }) })
            : previous;
        return {
          next,
          output: [
            store.stage(next, () => {
              decision = next;
            }),
          ],
          needs: [],
        };
      },
    },
    [0],
    [
      // [LAW:locality-or-seam] Unrelated assembly motion cannot change this
      // response's decision. Select the live carrier's rated impact only.
      current(
        state,
        (frame) =>
          frame.canReceive(id)
            ? ratedImpact(frame.impacts, id, limit)
            : undefined,
        Object.is,
      ),
    ],
    (hit) => hit,
  );
  const response = draft.contribute(
    port,
    { source: "Impact break", decide: () => "once" },
    (split: Separation<S>) => separating(split),
    [0, 1],
    [
      accepted(ready, (value) => value.plan, Object.is),
      accepted(state, (frame) => frame.canReceive(id)),
    ],
    (plan, live, interval) =>
      plan && live && plan.hit.interval.end.value === interval.start.value
        ? plan.split
        : skipContribution,
    (input: AssemblyInput) => captureLoad(input),
  );
  // [LAW:single-enforcer] The pending split belongs to the response. A query
  // can inspect it without acquiring the authority to replace the debt.
  const plan = draft.bind(
    (value: Decision) => value.plan,
    [0],
    { 0: ready },
    (value) => value,
  );
  return [plan, selection, response, ready] as const;
}
