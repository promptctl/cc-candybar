// [LAW:verifiable-goals] A session new to the host continues the one its
// Claude Code process was showing, and only that process's.

import { reaction } from "mobx";

import {
  SessionContinuity,
  continuityFacts,
  type Arrival,
  type ProcessRecordSource,
} from "../../src/daemon/session-continuity";
import {
  sessionIdOf,
  type SessionId,
} from "../../src/daemon/foundations/session-id";

const A = sessionIdOf("a");
const B = sessionIdOf("b");

const processAt = (pid: number): ProcessRecordSource => ({
  kind: "process",
  pid,
  recordDir: "/claude/sessions",
});

// Each process's start as Claude Code's record gives it, and every read.
const processes = (starts: Record<number, string | null>) => {
  const reads: number[] = [];
  const continuity = new SessionContinuity((dir, pid) => {
    expect(dir).toBe("/claude/sessions");
    reads.push(pid);
    return starts[pid] ?? null;
  });
  return { continuity, reads, starts };
};

const known: Arrival = { kind: "known" };
const fresh = (why: Extract<Arrival, { kind: "fresh" }>["why"]): Arrival => ({
  kind: "fresh",
  why,
});
const continues = (session: typeof A): Arrival => ({
  kind: "continues",
  session,
});

test("a process that starts showing a session the host holds nothing of continues its last", () => {
  const { continuity, reads } = processes({ 7: "Mon" });
  expect(continuity.observe(A, processAt(7), true)).toEqual(
    fresh("process-showed-none"),
  );
  expect(continuity.observe(B, processAt(7), true)).toEqual(continues(A));
  // Every later request of the session is one lookup: the record is read
  // only when the process shows another session.
  expect(continuity.observe(B, processAt(7), false)).toEqual(known);
  expect(continuity.observe(B, processAt(7), true)).toEqual(known);
  expect(reads).toEqual([7, 7]);
});

test("a session the host already holds something of continues nothing, and is what the next continues", () => {
  const { continuity } = processes({ 7: "Mon" });
  continuity.observe(A, processAt(7), true);
  // `/resume` of a session kept from before.
  expect(continuity.observe(B, processAt(7), false)).toEqual(known);
  expect(continuity.observe(sessionIdOf("c"), processAt(7), true)).toEqual(
    continues(B),
  );
});

// The record is bounded by count, and a process still observed keeps its place:
// the ones that go are those observed longest ago, which have ended.
test("a process observed all along is still known after many others came and went", () => {
  const starts: Record<number, string> = { 7: "Mon" };
  for (let pid = 1000; pid < 1300; pid += 1) starts[pid] = "Tue";
  const { continuity } = processes(starts);
  continuity.observe(A, processAt(7), true);
  for (let pid = 1000; pid < 1300; pid += 1) {
    continuity.observe(sessionIdOf(`other-${pid}`), processAt(pid), true);
    continuity.observe(A, processAt(7), false);
  }
  expect(continuity.observe(B, processAt(7), true)).toEqual(continues(A));
});

test("another process's session is never continued", () => {
  const { continuity } = processes({ 7: "Mon", 8: "Mon" });
  continuity.observe(A, processAt(7), true);
  expect(continuity.observe(B, processAt(8), true)).toEqual(
    fresh("process-showed-none"),
  );
});

test("a process id taken by a later process continues nothing of the one before", () => {
  const { continuity, starts } = processes({ 7: "Mon" });
  continuity.observe(A, processAt(7), true);
  starts[7] = "Tue";
  expect(continuity.observe(B, processAt(7), true)).toEqual(
    fresh("process-id-reused"),
  );
  // The later process is the one followed from here.
  expect(continuity.observe(sessionIdOf("c"), processAt(7), true)).toEqual(
    continues(B),
  );
});

// [LAW:nothing-unseen] A new session tied to none says which fact was missing.
test.each([
  [
    "no record of its start",
    { 7: null },
    processAt(7),
    "process-has-no-record",
  ],
  [
    "no process reported",
    { 7: "Mon" },
    { kind: "none" } as const,
    "process-not-reported",
  ],
] as const)(
  "a process with %s continues nothing, and says why",
  (_, starts, source, why) => {
    const { continuity } = processes({ ...starts });
    continuity.observe(A, source, true);
    expect(continuity.observe(A, source, false)).toEqual(known);
    expect(continuity.observe(sessionIdOf("c"), source, true)).toEqual(
      fresh(why),
    );
  },
);

test("what the log says of a new session", () => {
  expect(continuityFacts({ kind: "continues", session: A })).toEqual({
    continuity: "continues",
    continues: "a",
  });
  expect(continuityFacts({ kind: "fresh", why: "process-id-reused" })).toEqual({
    continuity: "process-id-reused",
  });
});

test("a process whose agent keeps no records is still known by the session it asks for, and continues none", () => {
  const { continuity, reads } = processes({});
  const bare: ProcessRecordSource = { kind: "process-without-records", pid: 9 };
  expect(continuity.requested(9)).toBeUndefined();
  expect(continuity.observe(A, bare, true)).toEqual(
    fresh("process-showed-none"),
  );
  expect(continuity.observe(B, bare, true)).toEqual(
    fresh("agent-keeps-no-records"),
  );
  expect(continuity.requested(9)).toBe(B);
  expect(reads).toEqual([]);
});

test("a process asking for the same session again changes nothing a reader follows", () => {
  const { continuity } = processes({});
  const bare: ProcessRecordSource = { kind: "process-without-records", pid: 9 };
  continuity.observe(A, bare, true);
  const woke: Array<SessionId | undefined> = [];
  const stop = reaction(
    () => continuity.requested(9),
    (session) => woke.push(session),
  );
  continuity.observe(A, bare, false);
  continuity.observe(A, bare, false);
  expect(woke).toEqual([]);
  continuity.observe(B, bare, true);
  expect(woke).toEqual([B]);
  stop();
});
