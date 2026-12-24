// [LAW:one-source-of-truth] What each running Claude Code instance says of
// itself (its focus and the conversation it shows), as its cc-candybar
// plugin reports it. Keyed by the instance's process: two instances in one
// directory are two entries, and an instance stays one entry as its
// conversation changes under /clear and resume. Renders never write here:
// the statusline a process last rendered is session-continuity.ts's.

import { compareStructural, computed, observable, runInAction } from "mobx";

import { claims, type Focus } from "../../plugin/hooks/observation.js";
import type { HeardObservation, HeardSaid } from "./claude-observation.js";
import type { SessionId } from "./foundations/session-id.js";
import type { Observed, Refusal } from "./foundations/protocol.js";
import type { RequestId } from "../renderer-interface/interface.js";
import { eventLine } from "../utils/logfmt.js";
import type { DaemonLogger } from "../utils/logger.js";
import { evictedPast, putNewest } from "../utils/recency.js";

// [LAW:carrying-cost] An instance that dies blurred is never heard again, so
// the registry keeps the instances heard most recently, as the continuity map
// does for the same reason.
const MAX_INSTANCES = 256;
// Copies of one process's hooks module a reload replaced, refused afterwards.
const MAX_RETIRED_COPIES = 8;

// The connection holding a claim, as the registry may end it: answered with
// why, so its instance knows not to renew it.
export interface ClaimHolder {
  readonly end: (observed: Observed) => void;
}

// [LAW:types-are-the-program] What became of an observation: a claim the
// host now holds (its connection's close is its `release`), or an answer.
export type Taking =
  | { readonly kind: "held"; readonly release: () => void }
  | { readonly kind: "answered"; readonly observed: Observed }
  // The daemon is closing and takes nothing.
  | { readonly kind: "refused"; readonly refusal: Refusal };

interface Instance {
  readonly copy: string;
  // [LAW:no-ambient-temporal-coupling] The ordering floor: the last observation
  // taken, which outlives its claim's close, so a renewal at this seq takes
  // the claim up again and nothing below it is taken.
  readonly seq: number;
  readonly said: HeardSaid;
  readonly retired: readonly string[];
  // When the host last heard this instance move into focus, or first heard
  // it: its order among the requests the daemon accepted. Renewals and
  // conversation changes never move it, so a busy instance cannot take focus
  // by speaking often.
  readonly gained: RequestId;
  // The connection standing for its claim, or null: a focused instance whose
  // claim has closed is gone or unreachable, and counts as unknown.
  readonly claim: ClaimHolder | null;
}

// [LAW:types-are-the-program] What the host can say of one instance. A present
// instance whose conversation is null (between /clear's end and Claude Code
// naming the next one) is heard, which is a different fact from never heard.
export type InstanceView =
  | { readonly kind: "unheard" }
  | { readonly kind: "ended" }
  | {
      readonly kind: "present";
      readonly focus: Focus;
      readonly conversation: SessionId | null;
    };

const UNHEARD: InstanceView = { kind: "unheard" };

// An instance's state in one word, for its log line: its focus while present.
const stateOf = (view: InstanceView): string =>
  view.kind === "present" ? view.focus : view.kind;

// [LAW:one-source-of-truth] A focused instance's closed claim is the host's
// only sign that the instance is gone, so it reads as never heard. What it
// last said is kept beneath the view, so a renewal at the same seq after a
// reconnect takes both its focus and its conversation up again.
const viewOf = (instance: Instance | undefined): InstanceView =>
  instance === undefined
    ? UNHEARD
    : instance.said.kind === "ended"
      ? { kind: "ended" }
      : instance.said.focus === "focused" && instance.claim === null
        ? UNHEARD
        : instance.said;

export class ClaudeInstances {
  private readonly instances = observable.map<number, Instance>(
    {},
    { deep: false },
  );

  constructor(private readonly log: DaemonLogger) {}

  view(pid: number): InstanceView {
    return viewOf(this.instances.get(pid));
  }

  // The instance that holds keyboard focus: of the instances whose claim
  // stands, the one that moved into focus last. Null when none claims it.
  focused(): {
    readonly pid: number;
    readonly conversation: SessionId | null;
  } | null {
    return this.claimant.get();
  }

  // [LAW:no-ambient-temporal-coupling] Compared by value, so a renewed claim,
  // which changes nothing anyone can say, wakes no reaction.
  private readonly claimant = computed(
    () => {
      let best: {
        pid: number;
        gained: RequestId;
        conversation: SessionId | null;
      } | null = null;
      for (const [pid, instance] of this.instances) {
        if (instance.claim === null || instance.said.kind !== "present")
          continue;
        if (best === null || instance.gained > best.gained)
          best = {
            pid,
            gained: instance.gained,
            conversation: instance.said.conversation,
          };
      }
      return best && { pid: best.pid, conversation: best.conversation };
    },
    { equals: compareStructural },
  );

  // Takes one observation, sent by `holder`'s connection, which accepted it
  // as request `order`.
  take(
    observation: HeardObservation,
    order: RequestId,
    holder: ClaimHolder,
  ): Taking {
    const { pid, copy, seq, said } = observation;
    const was = this.instances.get(pid);
    if (was !== undefined && was.copy !== copy && was.retired.includes(copy))
      return answered("retired");
    const sameCopy = was !== undefined && was.copy === copy;
    if (sameCopy && seq < was.seq) return answered("late");
    const again = sameCopy && seq === was.seq;
    const base: Instance = again
      ? was
      : {
          copy,
          seq,
          said,
          retired:
            was === undefined || sameCopy
              ? (was?.retired ?? [])
              : [was.copy, ...was.retired].slice(0, MAX_RETIRED_COPIES),
          gained:
            was === undefined || (claims(said) && !claims(was.said))
              ? order
              : was.gained,
          claim: null,
        };
    // [LAW:single-enforcer] Whatever the newest observation is, the claim it
    // replaces is ended here, answered so its instance stops renewing it.
    const replaced = was?.claim ?? null;
    const holds = claims(base.said);
    const next: Instance = { ...base, claim: holds ? holder : null };
    runInAction(() => {
      putNewest(this.instances, pid, next);
      evictedPast(this.instances, MAX_INSTANCES);
    });
    if (replaced !== null && replaced !== holder) replaced.end("superseded");
    this.said(pid, was, next);
    return holds
      ? { kind: "held", release: () => this.released(pid, holder) }
      : answered(again ? "again" : "taken");
  }

  // A claim's connection closed: its instance is gone (exit, kill, a reload)
  // or the host is unreachable to it, unless a newer one already stands.
  private released(pid: number, holder: ClaimHolder): void {
    const instance = this.instances.get(pid);
    if (instance?.claim !== holder) return;
    const next = { ...instance, claim: null };
    runInAction(() => this.instances.set(pid, next));
    this.said(pid, instance, next);
  }

  // [LAW:nothing-unseen] One line for each change in what the host can say of
  // an instance, and what it said before.
  private said(pid: number, was: Instance | undefined, now: Instance): void {
    const before = viewOf(was);
    const after = viewOf(now);
    if (
      was !== undefined &&
      compareStructural(before, after) &&
      was.copy === now.copy
    )
      return;
    this.log(
      "info",
      eventLine("claude instance", [
        ["pid", String(pid)],
        ["copy", now.copy],
        ["seq", String(now.seq)],
        ["focus", stateOf(after)],
        [
          "conversation",
          (after.kind === "present" && after.conversation) || "-",
        ],
        ["was", was === undefined ? "-" : stateOf(before)],
      ]),
    );
  }
}

const answered = (observed: Observed): Taking => ({
  kind: "answered",
  observed,
});
