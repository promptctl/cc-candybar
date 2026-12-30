import {
  computedOutput,
  type ComputedReceiving,
  type Lifetime,
  type Local,
  type Reference,
} from "./access.js";
import type { TimedEdit } from "./edit.js";
import type { Flight, Launch } from "./flight.js";
import type { GrainId } from "./grains.js";
import type { Quantity, Tick } from "./description.js";
import {
  stockReading,
  type GrainStock,
  type StockBirth,
} from "./grain-stock.js";
import { accepted, current, type InputAt } from "./input.js";
import type { createTimedWorld } from "./membership.js";
import type { Outcome } from "./outcome.js";
import { skipContribution } from "./contribution.js";
import { whole } from "./output.js";
import { completed } from "./operation.js";
import { stockDonor, type AssemblyFrame, type Pose } from "./rigid.js";
import type { BodyId } from "./roster.js";
import {
  departingStock,
  StockDeparture,
  type GrainLayout,
  type StockOffer,
} from "./stock-departure.js";

interface Donor<W extends symbol> {
  readonly accepted: AssemblyFrame;
  readonly id: BodyId;
  readonly departure:
    | ComputedReceiving<W, StockDeparture, AssemblyFrame>
    | Local<ComputedReceiving<W, StockDeparture, AssemblyFrame>>;
}
interface Recipient<W extends symbol, P extends symbol> {
  readonly accepted: Flight<P>;
  readonly credit:
    | ComputedReceiving<W, StockBirth, Flight<P>>
    | Local<ComputedReceiving<W, StockBirth, Flight<P>>>;
}
export interface GrainShare<P extends symbol> {
  readonly id: GrainId<P>;
  readonly launch: Launch;
  readonly mass: Quantity<"kg">;
}
export interface StockAllocation<P extends symbol> {
  readonly tick: Tick;
  readonly donor: Pose<BodyId>;
  readonly shares: readonly [GrainShare<P>, GrainShare<P>];
}

type Offers<W extends symbol> = (
  side: 0 | 1,
) => InputAt<W, StockBirth | undefined, "current">;
export interface StockHandoff<W extends symbol, P extends symbol> {
  readonly record: Reference<W, StockAllocation<P> | null>;
  readonly withdraw: (d: Pick<TimedEdit<W>, "withdraw">) => undefined;
}

/** Group the author routes and matched acceptance, with one withdrawal operation. */
export function offerStockToGrains<W extends symbol, P extends symbol>(
  world: Pick<ReturnType<typeof createTimedWorld<W>>, "edit">,
  donor: Donor<W>,
  recipient: Recipient<W, P>,
  layout: GrainLayout,
  routes: (d: Pick<TimedEdit<W>, "contribute">, offers: Offers<W>) => undefined,
): Outcome<StockHandoff<W, P>> {
  const installed = world.edit((d) => {
    const { record, dependencies, offer } = declareStockHandoff(
      d,
      donor,
      recipient,
      layout,
    );
    const senders: Array<Local<Lifetime<W>>> = [];
    completed(
      routes(
        {
          contribute(
            to,
            supply,
            operation,
            roles,
            provider,
            project,
            ...policy
          ) {
            const sender = d.contribute(
              to,
              supply,
              operation,
              roles,
              provider,
              project,
              ...policy,
            );
            senders.push(sender);
            return sender;
          },
        },
        offer,
      ),
    );
    return [record, ...dependencies, ...senders] as const;
  });
  if (!installed.accepted) return installed;
  const [record, ...dependencies] = installed.result;
  return {
    ...installed,
    result: Object.freeze({
      record,
      withdraw(d: Pick<TimedEdit<W>, "withdraw">) {
        for (const binding of dependencies) d.withdraw(binding);
        return undefined;
      },
    }),
  };
}

function declareStockHandoff<W extends symbol, P extends symbol>(
  d: Pick<TimedEdit<W>, "install" | "connect" | "contribute" | "evolve">,
  { departure, accepted: source, id }: Donor<W>,
  { credit, accepted: destination }: Recipient<W, P>,
  layout: GrainLayout,
) {
  const donorFrame = computedOutput(departure);
  const recipientFrame = computedOutput(credit);
  const stock = destination[stockReading];
  if (!stock) throw RangeError("expected a measured stock recipient");
  const pose = stockDonor(source, id);
  const [a, b] = layout.numbers;
  if (destination.member(a) || destination.member(b))
    throw RangeError("occupied grain number");
  const request = new StockDeparture(pose, stock.recipient, {
    numbers: [a, b],
    axis: layout.axis,
  });
  const required = d.connect(
    [
      {
        role: "recipient",
        accepts: (frame: Flight<P>) =>
          frame[stockReading]?.recipient === stock.recipient,
      },
    ],
    { recipient: recipientFrame },
  );
  const pending = d.contribute(
    departure,
    { source: "Solved stock departure", decide: () => "once" },
    (value: StockDeparture) => value,
    ["donor"],
    {
      donor: accepted(donorFrame, (frame) => frame.canReceive(request.donor)),
    },
    (live) => (live ? request : skipContribution),
    (value) => value,
  );
  const keep = (value: StockAllocation<P> | null) => value;
  const record = d.install<StockAllocation<P> | null>(
    { id: Symbol("stock allocation"), initial: null },
    keep,
  );
  const offer = current(
    donorFrame,
    (frame) => frame[departingStock](request),
    Object.is,
  );
  const arrived = current(
    recipientFrame,
    (frame) => frame[stockReading],
    Object.is,
  );
  const mass = Object.freeze({
    unit: "kg" as const,
    value: stock.recipient.kilograms,
  });
  const settlement = d.evolve(
    [whole(record, Object.is)],
    {
      initial: null as StockAllocation<P> | null,
      capture: keep,
      evolve(
        before,
        [proposed, arrived]: readonly [
          StockOffer | undefined,
          GrainStock<P> | undefined,
        ],
        interval,
      ) {
        let next = before;
        if (proposed?.interval === interval) {
          const [first, second] = proposed.births;
          const a = arrived?.admitted(first);
          const b = arrived?.admitted(second);
          if (!a || !b)
            throw RangeError("both awarded stock births must arrive");
          const share = (id: GrainId<P>, birth: StockBirth) =>
            Object.freeze({ id, launch: birth.grain, mass });
          const shares = Object.freeze([
            share(a, first),
            share(b, second),
          ] as const);
          next = Object.freeze({
            tick: interval.end,
            donor: proposed.pose,
            shares,
          });
        }
        return { next, output: [next], needs: [] };
      },
    },
    ["offer", "arrived"],
    { offer, arrived },
    (offer, arrived) => [offer, arrived] as const,
  );
  return {
    record,
    dependencies: [pending, required, settlement] as const,
    offer: (side: 0 | 1) =>
      current(
        donorFrame,
        (frame) => frame[departingStock](request)?.births[side],
        Object.is,
      ),
  };
}
