// [LAW:verifiable-goals] What a launch makes of the reports of its agent: one
// claim on its pane, the launched process's, under the session it came to
// last, whatever process of the agent reported; only that session is kept
// past the silence that retires others; and its end ends exactly the
// sessions it still holds. A process that only inherited the launch's id is
// no part of it.

import type { SessionId } from "../../src/daemon/foundations/session-id";
import {
  LaunchedSessions,
  type LaunchFacts,
} from "../../src/daemon/launched-sessions";
import type {
  ProcessProbe,
  StartTimeRead,
} from "../../src/proc/process-fingerprint";
import type { Monotonic } from "../../src/time";
import { fakeProbe, type FakeProbe } from "../../src/proc/process-probe-fake";

const sid = (id: string) => id as SessionId;

// The launched process, gone unless a case starts it; the agent a wrapper
// started under it; a process started from inside the agent that runs
// elsewhere now (a tmux server's pane), which inherited the launch's id.
const LAUNCHED_PID = 100;
const AGENT = 201;
const INHERITED = 301;

function machine(): FakeProbe {
  const probe = fakeProbe();
  probe.start(AGENT, null, LAUNCHED_PID);
  probe.start(INHERITED, null, 1);
  return probe;
}

function launches(probe: ProcessProbe = machine()) {
  const ended: SessionId[][] = [];
  const lines: string[] = [];
  // What a detached task left running, which a case awaits.
  const detached: unknown[] = [];
  const owner = new LaunchedSessions({
    probe,
    clock: {
      monotonic: () => 0 as Monotonic,
      detach: (_task, fire) => void detached.push(fire()),
    },
    ended: (sessions) => void ended.push([...sessions]),
    log: (_level, line) => void lines.push(line),
  });
  // A report, once what the launch reads of its process has settled.
  const report = async (
    session: string,
    launchId: string | undefined,
    pid = AGENT,
  ) => {
    const admission = owner.admit({ sessionId: sid(session), pid }, launchId);
    await Promise.all(detached);
    return admission;
  };
  return { ended, owner, detached, lines, report };
}

const LAUNCHED: LaunchFacts = {
  agent: "claude-code",
  pid: LAUNCHED_PID,
  launchId: "L1",
  sessions: [sid("born")],
};
const RELAUNCHED: LaunchFacts = { ...LAUNCHED, pid: 200, launchId: "L2" };

describe("a launch's claim on its pane", () => {
  test("is the launched process's, under the session it came to last, whichever of its agent's processes reported", async () => {
    const { owner, report } = launches();
    await owner.hold(LAUNCHED);
    await report("born", "L1");
    await report("cleared", "L1");
    expect(owner.claimOf({ sessionId: sid("born"), pid: AGENT })).toEqual({
      sid: "cleared",
      pid: LAUNCHED_PID,
    });
    expect(owner.claimOf({ sessionId: sid("cleared"), pid: AGENT })).toEqual({
      sid: "cleared",
      pid: LAUNCHED_PID,
    });
    expect(owner.holds(sid("cleared"))).toBe(true);
    expect(owner.holds(sid("born"))).toBe(false);
  });

  test("of a session nobody launched is its own process's, and none without one", () => {
    const { owner } = launches();
    expect(owner.claimOf({ sessionId: sid("own"), pid: 300 })).toEqual({
      sid: "own",
      pid: 300,
    });
    expect(owner.claimOf({ sessionId: sid("own"), pid: undefined })).toBeNull();
  });
});

describe("a launch's end", () => {
  test("ends every session its agent reported under it, and only those", async () => {
    const { owner, ended, detached, report } = launches();
    const close = await owner.hold(LAUNCHED);
    await report("cleared", "L1");
    await report("unlaunched", undefined);
    await report("other", "L9");
    close();
    await Promise.all(detached);
    expect(ended).toEqual([["born", "cleared"]]);
    expect(owner.size).toBe(0);
  });

  test("refuses its agent's late reports, and nothing else's", async () => {
    const { owner, detached, report } = launches();
    const close = await owner.hold(LAUNCHED);
    await report("born", "L1");
    close();
    await Promise.all(detached);
    expect((await report("born", "L1")).kind).toBe("refused");
    expect((await report("born", "L9")).kind).toBe("admitted");
    expect((await report("born", undefined)).kind).toBe("admitted");
  });

  test("refuses its agent's last report, sent while the launch was still reading its process", async () => {
    let parent: (pid: number) => void = () => {};
    const probe: ProcessProbe = {
      ...machine(),
      parentOf: () =>
        new Promise(
          (resolve) => (parent = (pid) => resolve({ kind: "parent", pid })),
        ),
    };
    const { owner, detached } = launches(probe);
    const close = await owner.hold(LAUNCHED);
    owner.admit({ sessionId: sid("born"), pid: AGENT }, "L1");
    close();
    await detached.at(-1);
    expect(owner.admit({ sessionId: sid("born"), pid: AGENT }, "L1").kind).toBe(
      "refused",
    );
    parent(1);
    await Promise.all(detached);
  });

  test("ends at once a session its agent reported while the launch was reading its process", async () => {
    let parent: (pid: number) => void = () => {};
    const probe: ProcessProbe = {
      ...machine(),
      parentOf: () =>
        new Promise(
          (resolve) => (parent = (pid) => resolve({ kind: "parent", pid })),
        ),
    };
    const { owner, ended, detached } = launches(probe);
    const close = await owner.hold(LAUNCHED);
    owner.admit({ sessionId: sid("cleared"), pid: AGENT }, "L1");
    close();
    await detached.at(-1);
    expect(ended).toEqual([["born"]]);
    parent(LAUNCHED_PID);
    await Promise.all(detached);
    expect(ended).toEqual([["born"], ["cleared"]]);
  });

  test("is not undone by its launcher's last hold, sent after it", async () => {
    const { owner, ended, detached, lines, report } = launches();
    const close = await owner.hold(LAUNCHED);
    close();
    await Promise.all(detached);
    const last = await owner.hold(LAUNCHED);
    last();
    await Promise.all(detached);
    expect(ended).toEqual([["born"]]);
    expect(owner.size).toBe(0);
    expect(lines.some((l) => l.startsWith("launch held after its end"))).toBe(
      true,
    );
    expect((await report("born", "L1", LAUNCHED_PID)).kind).toBe("refused");
  });

  test("leaves a session a restart released, even when its old agent reports it after", async () => {
    const { owner, ended, detached, report } = launches();
    const close = await owner.hold(LAUNCHED);
    owner.release(sid("born"));
    await report("born", "L1");
    expect(owner.holds(sid("born"))).toBe(false);
    close();
    await Promise.all(detached);
    expect(ended.flat()).toEqual([]);
    await owner.hold(RELAUNCHED);
    expect(owner.holds(sid("born"))).toBe(true);
  });

  test("counts the launch while it stands, though a restart took its only session", async () => {
    const { owner } = launches();
    await owner.hold(LAUNCHED);
    owner.release(sid("born"));
    expect(owner.size).toBe(1);
  });
});

describe("a process of the launch's agent it has not seen", () => {
  test("is answered at once, and every session it reported while being read joins after", async () => {
    let parent: (pid: number) => void = () => {};
    const probe: ProcessProbe = {
      ...machine(),
      parentOf: () =>
        new Promise(
          (resolve) => (parent = (pid) => resolve({ kind: "parent", pid })),
        ),
    };
    const { owner, detached } = launches(probe);
    await owner.hold(LAUNCHED);
    owner.release(sid("born"));
    expect(owner.admit({ sessionId: sid("a"), pid: AGENT }, "L1").kind).toBe(
      "admitted",
    );
    owner.admit({ sessionId: sid("b"), pid: AGENT }, "L1");
    expect(owner.holds(sid("b"))).toBe(false);
    parent(LAUNCHED_PID);
    await Promise.all(detached);
    expect(owner.claimOf({ sessionId: sid("a"), pid: AGENT })).toEqual({
      sid: "b",
      pid: LAUNCHED_PID,
    });
  });
});

describe("a process whose parents cannot be read", () => {
  test("is said, and read again at its next report, joining once it can be told", async () => {
    const probe = fakeProbe();
    const { owner, lines, report } = launches(probe);
    await owner.hold(LAUNCHED);
    owner.release(sid("born"));
    await report("cleared", "L1");
    expect(owner.holds(sid("cleared"))).toBe(false);
    expect(
      lines.some((l) => l.startsWith("launch cannot tell its agent")),
    ).toBe(true);
    probe.start(AGENT, null, LAUNCHED_PID);
    await report("cleared", "L1");
    expect(owner.holds(sid("cleared"))).toBe(true);
  });
});

describe("a process that inherited a launch's id without being its agent", () => {
  test("adds nothing to the launch, keeps its own claim, and outlives the launch's end", async () => {
    const { owner, ended, detached, lines, report } = launches();
    const close = await owner.hold(LAUNCHED);
    await report("nested", "L1", INHERITED);
    expect(owner.holds(sid("born"))).toBe(true);
    expect(owner.claimOf({ sessionId: sid("nested"), pid: INHERITED })).toEqual(
      { sid: "nested", pid: INHERITED },
    );
    expect(
      lines.some((l) => l.startsWith("launch named by another process")),
    ).toBe(true);
    close();
    await Promise.all(detached);
    expect(ended).toEqual([["born"]]);
    expect((await report("nested", "L1", INHERITED)).kind).toBe("admitted");
  });
});

describe("a hold", () => {
  test("from an agent that has exited cannot take a session a live agent's launch holds", async () => {
    const probe = machine();
    probe.start(200, "Mon Dec 14 10:00:00 2026");
    const { owner, ended, detached, lines } = launches(probe);
    await owner.hold(RELAUNCHED);
    // The first launcher's last hold, sent after its agent exited.
    const close = await owner.hold(LAUNCHED);
    close();
    await Promise.all(detached);
    expect(ended.flat()).toEqual([]);
    expect(owner.claimOf({ sessionId: sid("born"), pid: AGENT })).toEqual({
      sid: "born",
      pid: 200,
    });
    expect(lines.some((l) => l.startsWith("launch left session out"))).toBe(
      true,
    );
  });

  test("of a launch that still stands is the same launch, and the earlier connection's close judges nothing", async () => {
    const probe = machine();
    const { owner, ended, detached, report } = launches(probe);
    const first = await owner.hold(LAUNCHED);
    await report("cleared", "L1");
    const second = await owner.hold(LAUNCHED);
    probe.end(LAUNCHED_PID);
    first();
    await Promise.all(detached);
    expect(ended).toEqual([]);
    expect(owner.holds(sid("cleared"))).toBe(true);
    second();
    await Promise.all(detached);
    expect(ended).toEqual([["born", "cleared"]]);
  });

  test("stands before its process's start time is read, so a report meanwhile joins it", async () => {
    let read: (r: StartTimeRead) => void = () => {};
    const probe: ProcessProbe = {
      ...machine(),
      startTime: () => new Promise((resolve) => (read = resolve)),
    };
    const { owner, report } = launches(probe);
    const held = owner.hold(LAUNCHED);
    await report("cleared", "L1");
    read({ kind: "start", token: "t" });
    await held;
    expect(owner.holds(sid("cleared"))).toBe(true);
  });
});

describe("a restart called off", () => {
  test("before its old agent exited gives the session back to the launch, whose end then ends it", async () => {
    const probe = machine();
    probe.start(LAUNCHED_PID, null);
    const { owner, ended, detached } = launches(probe);
    const close = await owner.hold(LAUNCHED);
    const undo = owner.release(sid("born"));
    undo();
    expect(owner.holds(sid("born"))).toBe(true);
    probe.end(LAUNCHED_PID);
    close();
    await Promise.all(detached);
    expect(ended).toEqual([["born"]]);
  });

  test("is not undone by its launcher reconnecting: the hold leaves the session out, and the launch's end leaves it alone", async () => {
    const { owner, ended, detached } = launches();
    const first = await owner.hold(LAUNCHED);
    owner.release(sid("born"));
    // The old launcher reconnects and names the session it was born as.
    const second = await owner.hold(LAUNCHED);
    expect(owner.holds(sid("born"))).toBe(false);
    first();
    second();
    await Promise.all(detached);
    expect(ended.flat()).toEqual([]);
  });

  test("after its launcher reconnected gives the session back to the one launch", async () => {
    const { owner, report } = launches();
    await owner.hold(LAUNCHED);
    const undo = owner.release(sid("born"));
    await owner.hold(LAUNCHED);
    undo();
    expect(owner.holds(sid("born"))).toBe(true);
    await report("born", "L1");
    expect(owner.holds(sid("born"))).toBe(true);
  });

  test("after its old agent exited ends the session then", async () => {
    const { owner, ended, detached, report } = launches();
    const close = await owner.hold(LAUNCHED);
    const undo = owner.release(sid("born"));
    close();
    await Promise.all(detached);
    expect(ended.flat()).toEqual([]);
    undo();
    expect(ended.flat()).toEqual(["born"]);
    // Its old agent's late report brings nothing back.
    expect((await report("born", "L1", LAUNCHED_PID)).kind).toBe("refused");
  });

  test("after its launch was let go leaves the session to its silence, and says so", async () => {
    const probe = machine();
    probe.start(LAUNCHED_PID, null);
    const { owner, ended, detached, lines } = launches(probe);
    const close = await owner.hold(LAUNCHED);
    const undo = owner.release(sid("born"));
    close();
    await Promise.all(detached);
    undo();
    expect(owner.holds(sid("born"))).toBe(false);
    expect(ended).toEqual([]);
    expect(
      lines.some(
        (l) => l.startsWith("launch left session out") && l.includes("let go"),
      ),
    ).toBe(true);
  });

  test("after another launch took the session leaves it with that launch", async () => {
    const { owner, ended } = launches();
    await owner.hold(LAUNCHED);
    const undo = owner.release(sid("born"));
    await owner.hold(RELAUNCHED);
    undo();
    expect(owner.claimOf({ sessionId: sid("born"), pid: AGENT })).toEqual({
      sid: "born",
      pid: 200,
    });
    expect(ended).toEqual([]);
  });
});

describe("launches standing side by side", () => {
  // A second agent of another kind, launched beside the first: its process,
  // still running, and the agent's own process under it.
  const BESIDE: LaunchFacts = {
    agent: "antigravity",
    pid: 500,
    launchId: "L5",
    sessions: [sid("agy-born")],
  };
  const BESIDE_AGENT = 601;
  const sideBySide = () => {
    const probe = machine();
    probe.start(BESIDE.pid, null);
    probe.start(BESIDE_AGENT, null, BESIDE.pid);
    return { ...launches(probe), probe };
  };

  // Each launch, the session its agent came to after its birth, the
  // process that reported it and the process standing for it in its pane.
  const CLAUDE_SIDE = {
    facts: LAUNCHED,
    session: "cleared",
    reporter: AGENT,
    claimant: LAUNCHED_PID,
  };
  const AGY_SIDE = {
    facts: BESIDE,
    session: "agy-conversation",
    reporter: BESIDE_AGENT,
    claimant: BESIDE.pid,
  };

  test.each([
    ["Claude Code's", [CLAUDE_SIDE, AGY_SIDE]],
    ["Antigravity CLI's", [AGY_SIDE, CLAUDE_SIDE]],
  ])(
    "launched %s first, each holds only what its own agent reported, and each claims its own pane",
    async (_first, order) => {
      const { owner, report } = sideBySide();
      for (const side of order) {
        await owner.hold(side.facts);
        await report(side.session, side.facts.launchId, side.reporter);
      }
      expect(owner.size).toBe(2);
      for (const side of order) {
        expect(owner.holds(sid(side.session))).toBe(true);
        expect(
          owner.claimOf({ sessionId: sid(side.session), pid: side.reporter }),
        ).toEqual({ sid: side.session, pid: side.claimant });
      }
      for (const side of order)
        for (const born of side.facts.sessions)
          expect(
            owner.claimOf({ sessionId: born, pid: side.reporter }),
          ).toEqual({ sid: side.session, pid: side.claimant });
      // One agent's report naming the other's launch joins neither.
      await report("stray", AGY_SIDE.facts.launchId, CLAUDE_SIDE.reporter);
      expect(owner.holds(sid("stray"))).toBe(false);
      expect(
        owner.claimOf({ sessionId: sid("stray"), pid: CLAUDE_SIDE.reporter }),
      ).toEqual({ sid: "stray", pid: CLAUDE_SIDE.reporter });
    },
  );

  test("one's end ends only its own sessions, and leaves the other standing and taking its agent's reports", async () => {
    const { owner, ended, detached, report } = sideBySide();
    const close = await owner.hold(CLAUDE_SIDE.facts);
    await owner.hold(AGY_SIDE.facts);
    for (const side of [CLAUDE_SIDE, AGY_SIDE])
      await report(side.session, side.facts.launchId, side.reporter);
    close();
    await Promise.all(detached);
    expect(ended).toEqual([
      [...CLAUDE_SIDE.facts.sessions, CLAUDE_SIDE.session],
    ]);
    expect(owner.size).toBe(1);
    const late = CLAUDE_SIDE;
    expect(
      (await report(late.session, late.facts.launchId, late.reporter)).kind,
    ).toBe("refused");
    const { facts, session, reporter, claimant } = AGY_SIDE;
    expect((await report(session, facts.launchId, reporter)).kind).toBe(
      "admitted",
    );
    expect(owner.holds(sid(session))).toBe(true);
    expect(owner.claimOf({ sessionId: sid(session), pid: reporter })).toEqual({
      sid: session,
      pid: claimant,
    });
  });

  // [LAW:verifiable-goals] An agent that resumes a conversation another
  // launch's agent has left is the one in it: its claim is its own launch's,
  // and the end of the launch that left it leaves it standing. One another
  // launch's agent is in stays that launch's.
  test("a conversation one's agent left is the other's once its agent resumes it, and the end of the one that left leaves it", async () => {
    const { owner, ended, detached, lines, report } = sideBySide();
    const close = await owner.hold(CLAUDE_SIDE.facts);
    await owner.hold(AGY_SIDE.facts);
    await report(CLAUDE_SIDE.session, "L1");
    const left = sid(CLAUDE_SIDE.session);
    // Claude Code's agent is in it, so Antigravity CLI's report leaves it.
    await report(left, "L5", BESIDE_AGENT);
    expect(owner.claimOf({ sessionId: left, pid: BESIDE_AGENT })).toEqual({
      sid: left,
      pid: LAUNCHED_PID,
    });
    await report("moved-on", "L1");
    await report(left, "L5", BESIDE_AGENT);
    expect(owner.claimOf({ sessionId: left, pid: BESIDE_AGENT })).toEqual({
      sid: left,
      pid: BESIDE.pid,
    });
    expect(owner.claimOf({ sessionId: sid("born"), pid: AGENT })).toEqual({
      sid: "moved-on",
      pid: LAUNCHED_PID,
    });
    expect(lines.filter((l) => l.startsWith("launch took session"))).toEqual([
      `launch took session sid=${left} launch=L5 from=L1 from-agent-in=moved-on`,
    ]);
    close();
    await Promise.all(detached);
    expect(ended).toEqual([["born", "moved-on"]]);
    expect(owner.holds(left)).toBe(true);
  });

  // [LAW:verifiable-goals] Where an agent is comes from its own reports
  // alone: not from the order its sessions came to its launch, and not from
  // its launcher's hold, which names only the session it was born as.
  test("an agent back in a session it left keeps it from the other's report", async () => {
    const { owner, ended, detached, report, probe } = sideBySide();
    await owner.hold(CLAUDE_SIDE.facts);
    const closeAgy = await owner.hold(AGY_SIDE.facts);
    await report("elsewhere", "L1");
    await report("born", "L1");
    await report("born", "L5", BESIDE_AGENT);
    probe.end(BESIDE.pid);
    expect(owner.holds(sid("born"))).toBe(true);
    expect(
      owner.claimOf({ sessionId: sid("born"), pid: BESIDE_AGENT }),
    ).toEqual({ sid: "born", pid: LAUNCHED_PID });
    closeAgy();
    await Promise.all(detached);
    expect(ended).toEqual([[...AGY_SIDE.facts.sessions]]);
    expect(owner.holds(sid("born"))).toBe(true);
  });

  test("a launcher's reconnecting hold takes back no session the other's agent resumed, and leaves its agent where it is", async () => {
    const { owner, report } = sideBySide();
    await owner.hold(CLAUDE_SIDE.facts);
    await owner.hold(AGY_SIDE.facts);
    await report("second", "L1");
    await report("born", "L5", BESIDE_AGENT);
    await report("third", "L5", BESIDE_AGENT);
    // Claude Code's launcher reconnects, naming the session it was born as.
    await owner.hold(CLAUDE_SIDE.facts);
    expect(owner.holds(sid("second"))).toBe(true);
    expect(owner.claimOf({ sessionId: sid("second"), pid: AGENT })).toEqual({
      sid: "second",
      pid: LAUNCHED_PID,
    });
    expect(owner.claimOf({ sessionId: sid("born"), pid: AGENT })).toEqual({
      sid: "third",
      pid: BESIDE.pid,
    });
  });

  test("a report that lands after its launch was let go takes nothing from the other", async () => {
    let parent: (pid: number) => void = () => {};
    const running = machine();
    running.start(BESIDE.pid, null);
    const probe: ProcessProbe = {
      ...running,
      parentOf: () =>
        new Promise(
          (resolve) => (parent = (pid) => resolve({ kind: "parent", pid })),
        ),
    };
    const { owner, ended, detached, lines, report } = launches(probe);
    await owner.hold(CLAUDE_SIDE.facts);
    const closeAgy = await owner.hold(AGY_SIDE.facts);
    // From the launched process itself, so no read waits on its parents.
    await report("elsewhere", "L1", LAUNCHED_PID);
    // Antigravity CLI's agent reports what Claude Code left, and is read.
    owner.admit({ sessionId: sid("born"), pid: BESIDE_AGENT }, "L5");
    closeAgy();
    await detached.at(-1);
    parent(BESIDE.pid);
    await Promise.all(detached);
    expect(ended).toEqual([]);
    expect(owner.claimOf({ sessionId: sid("born"), pid: AGENT })).toEqual({
      sid: "elsewhere",
      pid: LAUNCHED_PID,
    });
    expect(lines.some((l) => l.startsWith("launch took session"))).toBe(false);
  });
});
