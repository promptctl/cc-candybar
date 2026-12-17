import { when } from "mobx";
import { UNREAD_RUN, type WorldState } from "../../../src/facts/world-state";

// Whether a world state still holds a fact not answered yet: some built-in,
// some source, or some run the view subscribes to.
function unanswered(
  { builtins, sources, runs }: WorldState,
  subscribed: Iterable<string>,
): boolean {
  return [
    ...Object.values(builtins),
    ...Object.values(sources),
    ...[...subscribed].map((digest) => (runs[digest] ?? UNREAD_RUN).reading),
  ].some((reading) => reading.kind === "pending");
}

// A test's wait over a world state: until every fact it holds has answered.
export async function settledWorld(
  worldState: () => WorldState,
  subscribed: () => Iterable<string>,
): Promise<void> {
  await when(() => !unanswered(worldState(), subscribed()));
}
