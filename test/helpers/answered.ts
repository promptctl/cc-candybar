import { when } from "mobx";
import {
  isPending,
  type Outcome,
  type PayloadNode,
  type Pending,
} from "../../src/utils/outcome";
import type { Lane } from "../../src/utils/reading";
import { nameOf, type What } from "../../scripts/lib/until";
import { untilTestEnds } from "./test-end";

// A test's wait for an answer: resolves as soon as the read is not pending. The
// read must reach a MobX observable (a source's `reading`), so `when` wakes on
// the change itself, with no polling and no timer. The wait ends at its test's
// end, and `what` names the read in the failure.
export function answered<A extends PayloadNode>(
  read: () => A | Pending,
  what: What,
): Promise<A> {
  return untilTestEnds(async (ended) => {
    // The answer is taken in the same read that found it, so a change between
    // the wake and the return cannot hand back a value that is pending again.
    let answer: A | undefined;
    await when(
      () => {
        const current = read();
        if (isPending(current)) return false;
        answer = current;
        return true;
      },
      { signal: ended },
    );
    if (answer === undefined)
      throw new Error(`${nameOf(what)} resolved without an answer`);
    return answer;
  }, what);
}

// A lane's answer, waited for while it is not answered yet.
export function laneOutcome<T>(lane: Lane<T>, what: What): Promise<Outcome<T>> {
  return answered(() => lane.current(), what);
}
