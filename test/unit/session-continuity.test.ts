// [LAW:verifiable-goals] A session new to the host continues the one its
// Claude Code process was showing, and only that process's.

import {
  SessionContinuity,
  continuedOf,
  continuityFacts,
} from "../../src/daemon/session-continuity";
import { sessionIdOf } from "../../src/daemon/foundations/session-id";
import type { CheckedRenderRequest } from "../../src/renderer-interface/request-context";

const A = sessionIdOf("a");
const B = sessionIdOf("b");

const request = (
  session: string,
  parentPid: number | undefined,
  sourceConfigDir?: string,
): CheckedRenderRequest =>
  ({
    hookData: { session_id: sessionIdOf(session) },
    hints: { parentPid },
    sourceConfigDir,
  }) as unknown as CheckedRenderRequest;

// A request of a process under the one Claude Code directory of these cases.
const at = (session: string, pid: number) => request(session, pid, "/claude");

// Each process's start as Claude Code's record gives it, and every read.
const processes = (starts: Record<number, string | null>) => {
  const reads: number[] = [];
  const continuity = new SessionContinuity((dir, pid) => {
    expect(dir).toBe("/claude");
    reads.push(pid);
    return starts[pid] ?? null;
  });
  return { continuity, reads, starts };
};

const none = (why: string) => ({ kind: "none", why });
const continues = (session: typeof A) => ({ kind: "continues", session });

test("a process that starts showing a session the host holds nothing of continues its last", () => {
  const { continuity, reads } = processes({ 7: "Mon" });
  expect(continuity.heard(at("a", 7), true)).toEqual(
    none("process-showed-none"),
  );
  expect(continuity.heard(at("b", 7), true)).toEqual(continues(A));
  // Every later request of the session is one lookup: the record is read
  // only when the process shows another session.
  expect(continuity.heard(at("b", 7), false)).toBeUndefined();
  expect(continuity.heard(at("b", 7), true)).toBeUndefined();
  expect(reads).toEqual([7, 7]);
});

test("a session the host already holds something of continues nothing, and is what the next continues", () => {
  const { continuity } = processes({ 7: "Mon" });
  continuity.heard(at("a", 7), true);
  // `/resume` of a session kept from before.
  expect(continuity.heard(at("b", 7), false)).toBeUndefined();
  expect(continuity.heard(at("c", 7), true)).toEqual(continues(B));
});

// The record is bounded by count, and a process still heard keeps its place:
// the ones that go are those heard longest ago, which have ended.
test("a process heard all along is still known after many others came and went", () => {
  const starts: Record<number, string> = { 7: "Mon" };
  for (let pid = 1000; pid < 1300; pid += 1) starts[pid] = "Tue";
  const { continuity } = processes(starts);
  continuity.heard(at("a", 7), true);
  for (let pid = 1000; pid < 1300; pid += 1) {
    continuity.heard(at(`other-${pid}`, pid), true);
    continuity.heard(at("a", 7), false);
  }
  expect(continuity.heard(at("b", 7), true)).toEqual(continues(A));
});

test("another process's session is never continued", () => {
  const { continuity } = processes({ 7: "Mon", 8: "Mon" });
  continuity.heard(at("a", 7), true);
  expect(continuity.heard(at("b", 8), true)).toEqual(
    none("process-showed-none"),
  );
});

test("a process id taken by a later process continues nothing of the one before", () => {
  const { continuity, starts } = processes({ 7: "Mon" });
  continuity.heard(at("a", 7), true);
  starts[7] = "Tue";
  expect(continuity.heard(at("b", 7), true)).toEqual(none("process-id-reused"));
  // The later process is the one followed from here.
  expect(continuity.heard(at("c", 7), true)).toEqual(continues(B));
});

// [LAW:nothing-unseen] A new session tied to none says which fact was missing.
test.each([
  [
    "no record of its start",
    { 7: null },
    7,
    "/claude",
    "process-has-no-record",
  ],
  [
    "no process reported",
    { 7: "Mon" },
    undefined,
    "/claude",
    "process-not-reported",
  ],
  [
    "no Claude Code directory reported",
    { 7: "Mon" },
    7,
    undefined,
    "process-not-reported",
  ],
] as const)(
  "a process with %s continues nothing, and says why",
  (_, starts, pid, dir, why) => {
    const { continuity } = processes({ ...starts });
    continuity.heard(request("a", pid, dir), true);
    expect(continuity.heard(request("c", pid, dir), true)).toEqual(none(why));
  },
);

test("what a request's event says of a new session, and whom the renderer is told it continues", () => {
  expect(continuityFacts({ kind: "continues", session: A })).toEqual({
    continuity: "continues",
    continues: "a",
  });
  expect(continuityFacts({ kind: "none", why: "process-id-reused" })).toEqual({
    continuity: "process-id-reused",
  });
  expect(continuedOf({ kind: "continues", session: A })).toBe(A);
  expect(
    continuedOf({ kind: "none", why: "process-showed-none" }),
  ).toBeUndefined();
  expect(continuedOf(undefined)).toBeUndefined();
});
