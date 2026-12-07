// [LAW:verifiable-goals] A session new to the host continues the one its
// Claude Code process was showing, and only that process's.

import { SessionContinuity } from "../../src/daemon/session-continuity";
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

test("a process that starts showing a session the host holds nothing of continues its last", () => {
  const { continuity, reads } = processes({ 7: "Mon" });
  expect(continuity.heard(at("a", 7), true)).toBeUndefined();
  expect(continuity.heard(at("b", 7), true)).toBe(A);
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
  expect(continuity.heard(at("c", 7), true)).toBe(B);
});

test("another process's session is never continued", () => {
  const { continuity } = processes({ 7: "Mon", 8: "Mon" });
  continuity.heard(at("a", 7), true);
  expect(continuity.heard(at("b", 8), true)).toBeUndefined();
});

test("a process id taken by a later process continues nothing of the one before", () => {
  const { continuity, starts } = processes({ 7: "Mon" });
  continuity.heard(at("a", 7), true);
  starts[7] = "Tue";
  expect(continuity.heard(at("b", 7), true)).toBeUndefined();
  // The later process is the one followed from here.
  expect(continuity.heard(at("c", 7), true)).toBe(B);
});

test.each([
  ["no record of its start", { 7: null }, 7, "/claude"],
  ["no process reported", { 7: "Mon" }, undefined, "/claude"],
  ["no Claude Code directory reported", { 7: "Mon" }, 7, undefined],
] as const)("a process with %s continues nothing", (_, starts, pid, dir) => {
  const { continuity } = processes({ ...starts });
  continuity.heard(request("a", pid, dir), true);
  expect(continuity.heard(request("c", pid, dir), true)).toBeUndefined();
});
