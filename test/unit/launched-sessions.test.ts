// [LAW:verifiable-goals] What a launch makes of the reports of its agent: it
// holds one session, the one its agent is in, as its birth and its agent's
// own reports say and never as a hold says; one claim on its pane, the
// launched process's, under that session, whatever process of the agent
// reported; only that session is kept past the silence that retires others;
// and its end ends that session alone, so a session its agent left is free
// to any agent that resumes it. A process that only inherited the launch's
// id is no part of it.

import type { SessionId } from "../../src/daemon/foundations/session-id";
import {
  LaunchedSessions,
  type HeardReport,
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
  // The latest report the host heard naming each launch, as its record of
  // each session's latest request holds it.
  const heard = new Map<string, HeardReport>();
  const owner = new LaunchedSessions({
    probe,
    clock: {
      monotonic: () => 0 as Monotonic,
      detach: (_task, fire) => void detached.push(fire()),
    },
    ended: (sessions) => void ended.push([...sessions]),
    lastReport: (launchId) => heard.get(launchId) ?? null,
    log: (_level, line) => void lines.push(line),
  });
  // A report, once what the launch reads of its process has settled.
  const report = async (
    session: string,
    launchId: string | undefined,
    pid = AGENT,
  ) => {
    const admission = owner.admit({ sessionId: sid(session), pid }, launchId);
    if (admission.kind === "admitted" && launchId !== undefined)
      heard.set(launchId, { sessionId: sid(session), pid });
    await Promise.all(detached);
    return admission;
  };
  return { ended, owner, detached, lines, report };
}

// A launch at its birth, and the same launch as its launcher's hold names
// it: a reconnect, or a launcher that holds without a birth.
const LAUNCHED: LaunchFacts = {
  agent: "claude-code",
  pid: LAUNCHED_PID,
  launchId: "L1",
  born: sid("born"),
};
const HELD: LaunchFacts = { ...LAUNCHED, born: null };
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
  test("ends the session its agent is in, and none it left or others reported", async () => {
    const { owner, ended, detached, report } = launches();
    const close = await owner.hold(LAUNCHED);
    await report("cleared", "L1");
    await report("unlaunched", undefined);
    await report("other", "L9");
    close();
    await Promise.all(detached);
    expect(ended).toEqual([["cleared"]]);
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
  test("from an agent that has exited takes nothing, though a live agent's launch holds its old session", async () => {
    const probe = machine();
    probe.start(200, "Mon Dec 14 10:00:00 2026");
    const { owner, ended, detached } = launches(probe);
    await owner.hold(RELAUNCHED);
    // The first launcher's last hold, sent after its agent exited.
    const close = await owner.hold(HELD);
    close();
    await Promise.all(detached);
    expect(ended.flat()).toEqual([]);
    expect(owner.claimOf({ sessionId: sid("born"), pid: AGENT })).toEqual({
      sid: "born",
      pid: 200,
    });
  });

  test("says nothing of where its agent is: a launch it opens holds nothing until its agent reports", async () => {
    const { owner, report } = launches();
    await owner.hold(HELD);
    expect(owner.size).toBe(1);
    expect(owner.holds(sid("born"))).toBe(false);
    await report("resumed", "L1");
    expect(owner.holds(sid("resumed"))).toBe(true);
    // Its launcher reconnects, naming the launch again.
    await owner.hold(HELD);
    expect(owner.holds(sid("resumed"))).toBe(true);
  });

  test("of a launch whose agent's report the host already heard takes up that report, as one judged now", async () => {
    const { owner, report } = launches();
    // The host restarted: the agent's report came before its launcher's hold.
    await report("moved", "L1");
    await report("nested", "L1", INHERITED);
    await owner.hold(HELD);
    expect(owner.holds(sid("nested"))).toBe(false);
    const { owner: other, report: reported } = launches();
    await reported("moved", "L1");
    await other.hold(HELD);
    expect(other.holds(sid("moved"))).toBe(true);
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
    expect(ended).toEqual([["cleared"]]);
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
    born: sid("agy-born"),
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
      expect(owner.claimOf({ sessionId: sid("born"), pid: AGENT })).toEqual({
        sid: "cleared",
        pid: LAUNCHED_PID,
      });
    },
  );

  test("one's end ends only its own sessions, and leaves the other standing and taking its agent's reports", async () => {
    const { owner, ended, detached, report } = sideBySide();
    const close = await owner.hold(LAUNCHED);
    await owner.hold(BESIDE);
    await report("cleared", "L1");
    await report("agy-conversation", "L5", BESIDE_AGENT);
    close();
    await Promise.all(detached);
    expect(ended).toEqual([["cleared"]]);
    expect(owner.size).toBe(1);
    expect((await report("cleared", "L1")).kind).toBe("refused");
    expect((await report("agy-conversation", "L5", BESIDE_AGENT)).kind).toBe(
      "admitted",
    );
    expect(owner.holds(sid("agy-conversation"))).toBe(true);
    expect(
      owner.claimOf({ sessionId: sid("agy-conversation"), pid: BESIDE_AGENT }),
    ).toEqual({ sid: "agy-conversation", pid: BESIDE.pid });
  });

  // [LAW:verifiable-goals] A session an agent has left belongs to no launch,
  // so whichever agent resumes it, launched or not, holds it, claims its own
  // pane for it, and outlives the end of the agent that left it.
  test.each([
    ["the other launched agent", "L5", BESIDE_AGENT, BESIDE.pid],
    ["an agent nobody launched", undefined, 777, 777],
  ])(
    "a session one's agent left is %s's once it resumes it, and the end of the one that left it leaves it",
    async (_resumer, launchId, reporter, claimant) => {
      const { owner, ended, detached, report, probe } = sideBySide();
      probe.end(LAUNCHED_PID);
      const close = await owner.hold(LAUNCHED);
      await owner.hold(BESIDE);
      await report("cleared", "L1");
      await report("born", launchId, reporter);
      expect(owner.claimOf({ sessionId: sid("born"), pid: reporter })).toEqual({
        sid: "born",
        pid: claimant,
      });
      expect(owner.claimOf({ sessionId: sid("cleared"), pid: AGENT })).toEqual({
        sid: "cleared",
        pid: LAUNCHED_PID,
      });
      close();
      await Promise.all(detached);
      expect(ended).toEqual([["cleared"]]);
    },
  );

  test("an agent back in a session it left keeps it from the other's report", async () => {
    const { owner, ended, detached, lines, report, probe } = sideBySide();
    await owner.hold(LAUNCHED);
    const closeAgy = await owner.hold(BESIDE);
    await report("elsewhere", "L1");
    await report("born", "L1");
    await report("born", "L5", BESIDE_AGENT);
    expect(
      lines.filter((l) => l.startsWith("launch left session out")),
    ).toEqual([
      `launch left session out sid=born launch=L5 why="launch L1's agent is in it"`,
    ]);
    expect(owner.claimOf({ sessionId: sid("born"), pid: AGENT })).toEqual({
      sid: "born",
      pid: LAUNCHED_PID,
    });
    probe.end(BESIDE.pid);
    closeAgy();
    await Promise.all(detached);
    expect(ended).toEqual([["agy-born"]]);
    expect(owner.holds(sid("born"))).toBe(true);
  });

  test("a request its agent sent from a session it has left claims the launch's pane for the session its agent is in", async () => {
    const { owner, report } = sideBySide();
    await owner.hold(LAUNCHED);
    await report("left", "L1");
    await report("born", "L1");
    // The host replays the left session's cached request.
    expect(owner.claimOf({ sessionId: sid("left"), pid: AGENT })).toEqual({
      sid: "born",
      pid: LAUNCHED_PID,
    });
  });
});
