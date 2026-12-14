import { when } from "mobx";
import {
  isPending,
  type Outcome,
  type PayloadNode,
  type Pending,
} from "../../src/utils/outcome";
import type { Lane } from "../../src/utils/reading";

// A test's wait for an answer: resolves as soon as the read is not pending. The
// read must reach a MobX observable (a source's `reading`), so `when` wakes on
// the change itself, with no polling and no timer.
export async function answered<A extends PayloadNode>(
  read: () => A | Pending,
): Promise<A> {
  // The answer is taken in the same read that found it, so a change between
  // the wake and the return cannot hand back a value that is pending again.
  let answer: A | undefined;
  await when(() => {
    const current = read();
    if (isPending(current)) return false;
    answer = current;
    return true;
  });
  return answer as A;
}

// A lane's answer, waited for while it is not answered yet.
export function laneOutcome<T>(lane: Lane<T>): Promise<Outcome<T>> {
  return answered(() => lane.current());
}
