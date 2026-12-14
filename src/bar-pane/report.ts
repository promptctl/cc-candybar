// What the pane tells the host of its pointer between subscribes.
//
// [LAW:no-ambient-temporal-coupling] The host takes a report only from a pane
// whose stream it holds. A stream that is not open (the lane is switched off,
// the daemon is away, the subscribe has not landed) has nothing to tell it: the
// pane's facts ride the subscribe that opens the next, and the first frame of
// each stream restates them whole, so a change made while detached is not lost.
import type { OwnerFacts } from "../daemon/foundations/protocol";
import { describeFailure } from "../daemon/client-transport";
import type { tryPointerViaDaemon } from "../daemon/client";
import type { PanePlacement } from "../daemon/pane-subscription";

// The pane's hold on the session it follows: whether the host holds its stream.
export type Followed =
  | { readonly attached: false }
  | { readonly attached: true; readonly placement: PanePlacement };

export async function reportPointer(
  followed: Followed,
  send: (
    sessionId: string,
    facts: OwnerFacts,
  ) => ReturnType<typeof tryPointerViaDaemon>,
  facts: (placement: PanePlacement) => OwnerFacts,
  fail: (message: string) => void,
): Promise<void> {
  if (!followed.attached) return;
  const { placement } = followed;
  const sent = await send(placement.session, facts(placement));
  if (sent.kind !== "ok")
    fail(`pointer report failed: ${describeFailure(sent)}`);
}

// [LAW:types-are-the-program] What the pane follows. Before the host's first
// placement it follows nothing. Placed, the host holds its stream until the
// stream fails; a pane whose stream failed still shows, and says why, but
// sends the host nothing until the next placement holds the stream again.
export type Follow =
  | { readonly kind: "unplaced" }
  | {
      readonly kind: "placed";
      readonly placement: PanePlacement;
      readonly stream: "held" | "failed";
    };

// The pane shows a bar only while placed and shown. Read only as a guard:
// false says nothing of whether the pane is placed.
export const shown = (
  follow: Follow,
): follow is Extract<Follow, { kind: "placed" }> =>
  follow.kind === "placed" && follow.placement.shown;

// The host hears the pane only while it holds the stream of a shown pane.
export const heard = (follow: Follow): Followed =>
  shown(follow) && follow.stream === "held"
    ? { attached: true, placement: follow.placement }
    : { attached: false };
// Whether two moments belong to one placement's owner.
export const sameOwner = (a: Follow, b: Follow): boolean =>
  a.kind === "placed" &&
  b.kind === "placed" &&
  a.placement.owner === b.placement.owner;
