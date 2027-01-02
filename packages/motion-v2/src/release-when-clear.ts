import type { Reading, Receiving } from "./access.js";
import { skipContribution } from "./contribution.js";
import type { TimedEdit, MaterialEdit } from "./declaration.js";
import {
  Departure,
  Dispatch,
  endpoints,
  type DepartureReceipt,
} from "./departure.js";
import { current, type InputAt } from "./input.js";
import type { createTimedWorld } from "./membership.js";
import { captureLoad, type AssemblyInput } from "./point-load.js";
import { useAssemblyLoad, type AssemblyFrame } from "./rigid.js";

// [LAW:locality-or-seam] Only a change to passage wakes the pending
// contribution. Unrelated native motion is not a clearance dependency.
export function releaseWhenClear<W extends symbol>(
  world: Pick<ReturnType<typeof createTimedWorld<W>>, "edit">,
  state: Reading<W, AssemblyFrame>,
  port: Receiving<W, AssemblyInput>,
  ticket: Departure,
  clear: InputAt<W, boolean>,
  publish: (
    receipt: DepartureReceipt,
    edit: MaterialEdit<W>,
  ) => undefined = () => undefined,
) {
  function withdraw(edit: Pick<TimedEdit<W>, "withdraw">) {
    for (const entry of installed) edit.withdraw(entry);
    return undefined;
  }
  const result = world.edit((d) => {
    useAssemblyLoad(d, state, port);
    if (!Departure.is(ticket)) throw RangeError("expected a departure ticket");
    const request = new Dispatch(ticket);
    const guard = d.connect(
      [
        {
          role: "assembly",
          accepts: (f: AssemblyFrame) => !!endpoints(ticket, f),
        },
      ],
      { assembly: state },
    );
    const supply = d.contribute(
      port,
      { source: "departure request", decide: () => "once" },
      (q: Dispatch) => q,
      [0],
      [clear],
      (ready) => (ready ? request : skipContribution),
      captureLoad,
    );
    const settle = d.transform(
      {
        initial: undefined,
        evolve(next, value: DepartureReceipt | undefined, interval) {
          return {
            next,
            output:
              value?.interval.end.value === interval.end.value
                ? value
                : undefined,
            needs: [],
          };
        },
      },
      [0],
      [
        current(
          state,
          (f) => request.received(f.openings.get(ticket)),
          Object.is,
        ),
      ],
      (v) => v,
      (receipt: DepartureReceipt | undefined, edit) => {
        if (!receipt) return undefined;
        withdraw(edit);
        return publish(receipt, edit);
      },
      (v) => v,
    );
    return [guard, supply, settle] as const;
  });
  if (!result.accepted) return result;
  const installed = result.result;
  return { ...result, result: Object.freeze({ ticket, withdraw }) };
}
