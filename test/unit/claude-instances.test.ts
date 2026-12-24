// [LAW:behavior-not-structure] What the host can say of each running Claude
// Code instance from the observations its plugin sends: which instance holds
// focus and which conversation each shows, whatever order the sends arrive in.

import { autorun } from "mobx";

import {
  ClaudeInstances,
  type ClaimHolder,
  type Taking,
} from "../../src/daemon/claude-instances";
import type { Observed } from "../../src/daemon/foundations/protocol";
import type { Focus } from "../../plugin/hooks/observation";
import type { HeardObservation } from "../../src/daemon/claude-observation";
import { sessionIdOf } from "../../src/daemon/foundations/session-id";
import type { RequestId } from "../../src/renderer-interface/interface";

const A = 101;
const B = 202;

function rig() {
  const lines: string[] = [];
  const instances = new ClaudeInstances((_level, line) => lines.push(line));
  let order = 0;
  // A connection holding what it sent, and how the registry ended it.
  const send = (observation: HeardObservation) => {
    const ended: Observed[] = [];
    const holder: ClaimHolder = { end: (observed) => ended.push(observed) };
    order += 1;
    const taking: Taking = instances.take(
      observation,
      order as RequestId,
      holder,
    );
    return { taking, ended };
  };
  return { instances, lines, send };
}

const seen = (
  pid: number,
  seq: number,
  focus: Focus,
  conversation: string | null = "c",
  copy = `copy-${pid}`,
): HeardObservation => ({
  pid,
  copy,
  seq,
  said: {
    kind: "present",
    focus,
    conversation: conversation === null ? null : sessionIdOf(conversation),
  },
});

const release = (taking: Taking): void => {
  if (taking.kind !== "held") throw new Error(`not held: ${taking.kind}`);
  taking.release();
};

describe("the host's Claude Code instances", () => {
  it("knows nothing of an instance it never heard", () => {
    const { instances } = rig();
    expect(instances.view(A)).toEqual({
      kind: "unheard",
    });
    expect(instances.focused()).toBeNull();
  });

  it("keeps two instances in one directory apart", () => {
    const { instances, send } = rig();
    expect(send(seen(A, 1, "focused", "a")).taking.kind).toBe("held");
    expect(send(seen(B, 1, "blurred", "b")).taking).toEqual({
      kind: "answered",
      observed: "taken",
    });
    expect(instances.view(A)).toMatchObject({
      focus: "focused",
      conversation: "a",
    });
    expect(instances.view(B)).toMatchObject({
      focus: "blurred",
      conversation: "b",
    });
    expect(instances.focused()).toEqual({ pid: A, conversation: "a" });
  });

  it("never counts an unknown focus as focused", () => {
    const { instances, send } = rig();
    send(seen(A, 1, "unknown"));
    send(seen(B, 1, "unknown"));
    expect(instances.focused()).toBeNull();
  });

  it("changes nothing for a late or duplicate send", () => {
    const { instances, send, lines } = rig();
    send(seen(A, 3, "blurred", "new"));
    const before = lines.length;
    expect(send(seen(A, 2, "blurred", "old")).taking).toEqual({
      kind: "answered",
      observed: "late",
    });
    expect(send(seen(A, 3, "blurred", "new")).taking).toEqual({
      kind: "answered",
      observed: "again",
    });
    expect(instances.view(A)).toMatchObject({ conversation: "new" });
    expect(lines.length).toBe(before);
  });

  it("refuses a copy a reload replaced, whatever its seq", () => {
    const { instances, send } = rig();
    send(seen(A, 9, "blurred", "old", "first"));
    send(seen(A, 1, "blurred", "new", "second"));
    expect(send(seen(A, 10, "focused", "old", "first")).taking).toEqual({
      kind: "answered",
      observed: "retired",
    });
    expect(instances.view(A)).toMatchObject({
      focus: "blurred",
      conversation: "new",
    });
  });

  it("tells an instance between conversations from one never heard", () => {
    const { instances, send } = rig();
    send(seen(A, 1, "blurred", null));
    expect(instances.view(A)).toEqual({
      kind: "present",
      focus: "blurred",
      conversation: null,
    });
    expect(instances.view(B)).toEqual({ kind: "unheard" });
  });

  it("withdraws a focused instance whose claim closes", () => {
    const { instances, send } = rig();
    release(send(seen(A, 1, "focused")).taking);
    expect(instances.view(A)).toEqual({
      kind: "unheard",
    });
    expect(instances.focused()).toBeNull();
  });

  it("takes a renewed claim up without a gap, and the renewed one's close changes nothing", () => {
    const { instances, send, lines } = rig();
    const first = send(seen(A, 1, "focused"));
    const logged = lines.length;
    const renewal = send(seen(A, 1, "focused"));
    expect(renewal.taking.kind).toBe("held");
    expect(first.ended).toEqual(["superseded"]);
    release(first.taking);
    expect(instances.focused()).toEqual({ pid: A, conversation: "c" });
    expect(lines.length).toBe(logged);
    // A claim that closed is taken up again by the next renewal.
    release(renewal.taking);
    expect(instances.focused()).toBeNull();
    send(seen(A, 1, "focused"));
    expect(instances.focused()).toEqual({ pid: A, conversation: "c" });
    expect(instances.view(A)).toMatchObject({
      focus: "focused",
      conversation: "c",
    });
  });

  it("gives focus to the instance that moved into it last, never to one that speaks often", () => {
    const { instances, send } = rig();
    send(seen(A, 1, "focused", "a1"));
    // B gains focus later; A's blur was lost.
    send(seen(B, 1, "focused", "b"));
    expect(instances.focused()?.pid).toBe(B);
    // A, still claiming, changes conversation and renews: neither is a move
    // into focus.
    send(seen(A, 2, "focused", "a2"));
    send(seen(A, 2, "focused", "a2"));
    expect(instances.focused()?.pid).toBe(B);
    // A blurs and gains focus again: that is a move.
    send(seen(A, 3, "blurred", "a2"));
    send(seen(A, 4, "focused", "a2"));
    expect(instances.focused()).toEqual({ pid: A, conversation: "a2" });
  });

  it("ends a claim when its instance blurs", () => {
    const { instances, send } = rig();
    const claim = send(seen(A, 1, "focused"));
    send(seen(A, 2, "blurred"));
    expect(claim.ended).toEqual(["superseded"]);
    expect(instances.view(A)).toMatchObject({ focus: "blurred" });
    expect(instances.focused()).toBeNull();
  });

  it("withdraws an instance that ended, and a late send cannot bring it back", () => {
    const { instances, send } = rig();
    const claim = send(seen(A, 1, "focused", "a"));
    send({ pid: A, copy: `copy-${A}`, seq: 2, said: { kind: "ended" } });
    expect(claim.ended).toEqual(["superseded"]);
    expect(instances.view(A)).toEqual({
      kind: "ended",
    });
    expect(send(seen(A, 1, "focused", "a")).taking).toEqual({
      kind: "answered",
      observed: "late",
    });
    expect(instances.focused()).toBeNull();
  });

  it("is observable, so a consumer reacts to focus moving", () => {
    const { instances, send } = rig();
    const pids: (number | null)[] = [];
    const stop = autorun(() => pids.push(instances.focused()?.pid ?? null));
    send(seen(A, 1, "focused"));
    send(seen(B, 1, "focused"));
    send(seen(B, 1, "focused"));
    stop();
    expect(pids).toEqual([null, A, B]);
  });

  it("logs each change it can say once, and what it said before", () => {
    const { send, lines } = rig();
    send(seen(A, 1, "focused", "a"));
    send(seen(A, 2, "blurred", "a"));
    expect(lines).toEqual([
      "claude instance pid=101 copy=copy-101 seq=1 focus=focused conversation=a was=-",
      "claude instance pid=101 copy=copy-101 seq=2 focus=blurred conversation=a was=focused",
    ]);
  });
});
