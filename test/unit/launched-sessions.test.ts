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

// A launch at its birth, and the same launch as its launcher's hold names
// it: a reconnect, or a launcher that holds without a birth.
const LAUNCHED: LaunchFacts = {
  agent: "claude-code",
  pid: LAUNCHED_PID,
  launchId: "L1",
  environment: null,
  born: sid("born"),
};
const HELD: LaunchFacts = { ...LAUNCHED, born: null };
const RELAUNCHED: LaunchFacts = { ...LAUNCHED, pid: 200, launchId: "L2" };
// The agent a restart ends: the launched process, as its last request names
// it.
const RESTARTED = { pid: LAUNCHED_PID, launchId: "L1" };

describe("a launch's claim on its pane", () => {
  test("is the launched process's, under the session its agent is in, whichever of its agent's processes reported", async () => {
    const { owner, report } = launches();
    await owner.hold(LAUNCHED);
    await report("born", "L1");
    await report("cleared", "L1");
    expect(owner.claimOf({ sessionId: sid("born"), pid: AGENT }, "L1")).toEqual(
      {
        sid: "cleared",
        pid: LAUNCHED_PID,
      },
    );
    expect(
      owner.claimOf({ sessionId: sid("cleared"), pid: AGENT }, "L1"),
    ).toEqual({
      sid: "cleared",
      pid: LAUNCHED_PID,
    });
    expect(owner.holds(sid("cleared"))).toBe(true);
    expect(owner.holds(sid("born"))).toBe(false);
  });

  test("of a session nobody launched is its own process's, and none without one", () => {
    const { owner } = launches();
    expect(
      owner.claimOf({ sessionId: sid("own"), pid: 300 }, undefined),
    ).toEqual({
      sid: "own",
      pid: 300,
    });
    expect(
      owner.claimOf({ sessionId: sid("own"), pid: undefined }, undefined),
    ).toBeNull();
  });
});

// A feeder relays its agent's reports from a process of its own, so they
// name the agent's process and no launch: the feeder's environment is its
// own, and may even name a launch it was started under.
describe("a launch whose agent's reports a feeder relays", () => {
  const MUSE: LaunchFacts = { ...HELD, agent: "muse" };

  test("holds the session its agent's first relayed report names, and claims its pane through the launched process", async () => {
    const probe = machine();
    probe.start(LAUNCHED_PID, null);
    const { owner, report } = launches(probe);
    await owner.hold(MUSE);
    expect(owner.holds(sid("minted"))).toBe(false);
    expect((await report("minted", undefined, LAUNCHED_PID)).kind).toBe(
      "admitted",
    );
    expect(owner.holds(sid("minted"))).toBe(true);
    await report("next", "L9", LAUNCHED_PID);
    expect(owner.holds(sid("next"))).toBe(true);
    expect(owner.holds(sid("minted"))).toBe(false);
    expect(
      owner.claimOf({ sessionId: sid("next"), pid: LAUNCHED_PID }, undefined),
    ).toEqual({ sid: "next", pid: LAUNCHED_PID });
  });

  test("lends the environment its frames said while it stands, and none once it is let go", async () => {
    const probe = machine();
    probe.start(LAUNCHED_PID, null);
    const { owner, detached } = launches(probe);
    const said = { env: { A: "1" }, envKey: "k1" };
    await owner.hold(MUSE);
    // A frame that says none leaves the launch with none.
    expect(owner.environmentOf(LAUNCHED_PID)).toBeNull();
    await owner.hold({ ...MUSE, environment: said });
    expect(owner.environmentOf(LAUNCHED_PID)).toEqual(said);
    // A later plain hold keeps what an earlier frame said.
    const close = await owner.hold(MUSE);
    expect(owner.environmentOf(LAUNCHED_PID)).toEqual(said);
    expect(owner.environmentOf(AGENT)).toBeNull();
    // Its launcher's standing connection closes while the agent runs on.
    close();
    await Promise.all(detached);
    expect(owner.environmentOf(LAUNCHED_PID)).toBeNull();
  });

  test("ends that session the moment its agent exits, and refuses the agent's late reports", async () => {
    const probe = machine();
    probe.start(LAUNCHED_PID, null);
    const { owner, ended, detached, report } = launches(probe);
    const close = await owner.hold(MUSE);
    await report("minted", undefined, LAUNCHED_PID);
    probe.end(LAUNCHED_PID);
    close();
    await Promise.all(detached);
    expect(ended).toEqual([["minted"]]);
    expect((await report("minted", undefined, LAUNCHED_PID)).kind).toBe(
      "refused",
    );
  });

  test("takes the reports of a process that runs again under its exited agent's pid as another's", async () => {
    const probe = machine();
    probe.start(LAUNCHED_PID, null);
    const { owner, detached, report } = launches(probe);
    const close = await owner.hold(MUSE);
    await report("minted", undefined, LAUNCHED_PID);
    probe.end(LAUNCHED_PID);
    close();
    await Promise.all(detached);
    probe.start(LAUNCHED_PID, null);
    expect((await report("elsewhere", undefined, LAUNCHED_PID)).kind).toBe(
      "admitted",
    );
    expect(owner.holds(sid("elsewhere"))).toBe(false);
  });

  test("gives the reports of a pid launched again to the newer launch, while the older's end is still unjudged", async () => {
    const probe = machine();
    probe.start(LAUNCHED_PID, null);
    const { owner, report } = launches(probe);
    await owner.hold(MUSE);
    await report("first", undefined, LAUNCHED_PID);
    // The first agent exited, and before its launcher's close was judged a
    // new launch's agent started under the same pid.
    await owner.hold({ ...MUSE, launchId: "L2" });
    await report("second", undefined, LAUNCHED_PID);
    // The newer launch holds its agent's session, and the older keeps the
    // one its own agent was in, for its end to end.
    expect(owner.holds(sid("second"))).toBe(true);
    expect(owner.holds(sid("first"))).toBe(true);
  });

  test("leaves a relayed report from a process no launch started as its own", async () => {
    const probe = machine();
    probe.start(LAUNCHED_PID, null);
    const { owner, report } = launches(probe);
    await owner.hold(MUSE);
    expect((await report("unlaunched", undefined, 300)).kind).toBe("admitted");
    expect(owner.holds(sid("unlaunched"))).toBe(false);
    expect(
      owner.claimOf({ sessionId: sid("unlaunched"), pid: 300 }, undefined),
    ).toEqual({ sid: "unlaunched", pid: 300 });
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
    owner.admit({ sessionId: sid("left"), pid: AGENT }, "L1");
    owner.admit({ sessionId: sid("cleared"), pid: AGENT }, "L1");
    close();
    await detached.at(-1);
    expect(ended).toEqual([["born"]]);
    parent(LAUNCHED_PID);
    await Promise.all(detached);
    // Its agent had left the first session it reported for the second.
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
    owner.release(sid("born"), RESTARTED);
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
    owner.release(sid("born"), RESTARTED);
    expect(owner.size).toBe(1);
  });
});

describe("a process of the launch's agent it has not seen", () => {
  test("is answered at once, and the last session it reported while being read places its agent after", async () => {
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
    owner.release(sid("born"), RESTARTED);
    expect(owner.admit({ sessionId: sid("a"), pid: AGENT }, "L1").kind).toBe(
      "admitted",
    );
    owner.admit({ sessionId: sid("b"), pid: AGENT }, "L1");
    expect(owner.holds(sid("b"))).toBe(false);
    parent(LAUNCHED_PID);
    await Promise.all(detached);
    expect(owner.claimOf({ sessionId: sid("a"), pid: AGENT }, "L1")).toEqual({
      sid: "b",
      pid: LAUNCHED_PID,
    });
    expect(owner.holds(sid("a"))).toBe(false);
  });

  // [LAW:no-ambient-temporal-coupling] A read settles whenever it settles,
  // so what it lets through is placed by when it was heard.
  test("whose read settles after a later report of the launched process leaves the launch where that report put it", async () => {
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
    owner.admit({ sessionId: sid("older"), pid: AGENT }, "L1");
    owner.admit({ sessionId: sid("newer"), pid: LAUNCHED_PID }, "L1");
    parent(LAUNCHED_PID);
    await Promise.all(detached);
    expect(owner.holds(sid("newer"))).toBe(true);
    expect(owner.holds(sid("older"))).toBe(false);
    close();
    await Promise.all(detached);
    expect(ended).toEqual([["newer"]]);
  });
});

describe("a process whose parents cannot be read", () => {
  test("is said, and read again at its next report, placing its agent once it can be told", async () => {
    const probe = fakeProbe();
    const { owner, lines, report } = launches(probe);
    await owner.hold(LAUNCHED);
    owner.release(sid("born"), RESTARTED);
    probe.start(AGENT, null, null);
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

describe("a process that ended before its parents were read", () => {
  test("is said, and a later report from its pid is read as another process's", async () => {
    const probe = fakeProbe();
    const { owner, lines, report } = launches(probe);
    await owner.hold(LAUNCHED);
    owner.release(sid("born"), RESTARTED);
    await report("cleared", "L1");
    expect(owner.holds(sid("cleared"))).toBe(false);
    expect(
      lines.some((l) => l.startsWith("launch named by a process that ended")),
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
    expect(
      owner.claimOf({ sessionId: sid("nested"), pid: INHERITED }, "L1"),
    ).toEqual({ sid: "nested", pid: INHERITED });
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
    expect(owner.holds(sid("born"))).toBe(true);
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

  test("of a launch whose agent reported before it was held holds nothing until its agent's next report", async () => {
    const { owner, report } = launches();
    // The host restarted: the agent's report came before its launcher's hold.
    expect((await report("moved", "L1")).kind).toBe("admitted");
    await owner.hold(HELD);
    expect(owner.holds(sid("moved"))).toBe(false);
    await report("moved", "L1");
    expect(owner.holds(sid("moved"))).toBe(true);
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

  test("stands before its process's start time is read, so a report meanwhile places its agent", async () => {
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
    const undo = owner.release(sid("born"), RESTARTED);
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
    owner.release(sid("born"), RESTARTED);
    // The old launcher reconnects.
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
    const undo = owner.release(sid("born"), RESTARTED);
    await owner.hold(LAUNCHED);
    undo();
    expect(owner.holds(sid("born"))).toBe(true);
    await report("born", "L1");
    expect(owner.holds(sid("born"))).toBe(true);
  });

  test("after its old agent exited ends the session then", async () => {
    const { owner, ended, detached, report } = launches();
    const close = await owner.hold(LAUNCHED);
    const undo = owner.release(sid("born"), RESTARTED);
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
    const undo = owner.release(sid("born"), RESTARTED);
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

  // Two live agents in one session leave it with the launch whose agent came
  // to it first, a restart called off or not.
  test("after another launch's agent came to the session gives it back to the launch whose agent came first", async () => {
    const { owner, ended, detached } = launches();
    await owner.hold(LAUNCHED);
    const undo = owner.release(sid("born"), RESTARTED);
    const closeOther = await owner.hold(RELAUNCHED);
    undo();
    // The other launch's agent ends: the session stays with the first.
    closeOther();
    await Promise.all(detached);
    expect(ended.flat()).toEqual([]);
    expect(owner.holds(sid("born"))).toBe(true);
  });

  test("of an agent no launch knows takes nothing from the launch that holds the session", async () => {
    const { owner, lines } = launches();
    await owner.hold(LAUNCHED);
    owner.release(sid("born"), { pid: 777, launchId: undefined });
    expect(owner.holds(sid("born"))).toBe(true);
    expect(lines).toContain(
      "restart released nothing sid=born pid=777 launch=none",
    );
  });
});

describe("launches standing side by side", () => {
  // A second agent of another kind, launched beside the first: its process,
  // still running, and the agent's own process under it.
  const BESIDE: LaunchFacts = {
    agent: "antigravity",
    pid: 500,
    launchId: "L5",
    environment: null,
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
          owner.claimOf(
            { sessionId: sid(side.session), pid: side.reporter },
            side.facts.launchId,
          ),
        ).toEqual({ sid: side.session, pid: side.claimant });
      }
      expect(
        owner.claimOf({ sessionId: sid("born"), pid: AGENT }, "L1"),
      ).toEqual({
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
      owner.claimOf(
        { sessionId: sid("agy-conversation"), pid: BESIDE_AGENT },
        "L5",
      ),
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
      expect(
        owner.claimOf({ sessionId: sid("born"), pid: reporter }, launchId),
      ).toEqual({
        sid: "born",
        pid: claimant,
      });
      expect(
        owner.claimOf({ sessionId: sid("cleared"), pid: AGENT }, "L1"),
      ).toEqual({
        sid: "cleared",
        pid: LAUNCHED_PID,
      });
      close();
      await Promise.all(detached);
      expect(ended).toEqual([["cleared"]]);
    },
  );

  // [LAW:one-source-of-truth] A launch holds only the session its agent is
  // in, so an agent that goes to a session another launch's agent came to
  // first has left its own, and holds nothing until the other leaves.
  test("an agent that came second to a session leaves its own, holds nothing, and its end ends nothing", async () => {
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
    expect(owner.holds(sid("agy-born"))).toBe(false);
    // Its pane shows its own agent, in the session it went to, whichever
    // session the request named: the host replays the one it left.
    for (const named of ["born", "agy-born"])
      expect(
        owner.claimOf({ sessionId: sid(named), pid: BESIDE_AGENT }, "L5"),
      ).toEqual({ sid: "born", pid: BESIDE.pid });
    // It goes elsewhere from the session it was left out of, which stays
    // with the launch that held it: no hand-over to say.
    await report("agy-later", "L5", BESIDE_AGENT);
    expect(lines.filter((l) => l.endsWith("from=L5"))).toEqual([]);
    probe.end(BESIDE.pid);
    closeAgy();
    await Promise.all(detached);
    expect(ended.flat()).toEqual(["agy-later"]);
    expect(owner.holds(sid("born"))).toBe(true);
  });

  test("an agent that came second to a session holds it once the first one's agent leaves, and the log says so", async () => {
    const { owner, ended, detached, lines, report, probe } = sideBySide();
    const close = await owner.hold(LAUNCHED);
    const closeAgy = await owner.hold(BESIDE);
    await report("born", "L5", BESIDE_AGENT);
    await report("away", "L1");
    expect(lines).toContain("launch took session sid=born launch=L5 from=L1");
    probe.end(LAUNCHED_PID);
    close();
    await Promise.all(detached);
    expect(ended).toEqual([["away"]]);
    probe.end(BESIDE.pid);
    closeAgy();
    await Promise.all(detached);
    expect(ended).toEqual([["away"], ["born"]]);
  });

  test("a session two agents are in passes to the second when the first one's agent ends, and ends with the second", async () => {
    const { owner, ended, detached, lines, report, probe } = sideBySide();
    const close = await owner.hold(LAUNCHED);
    const closeAgy = await owner.hold(BESIDE);
    await report("born", "L5", BESIDE_AGENT);
    probe.end(LAUNCHED_PID);
    close();
    await Promise.all(detached);
    expect(ended.flat()).toEqual([]);
    expect(lines).toContain("launch took session sid=born launch=L5 from=L1");
    probe.end(BESIDE.pid);
    closeAgy();
    await Promise.all(detached);
    expect(ended.flat()).toEqual(["born"]);
  });

  test("a request its agent sent from a session it has left claims the launch's pane for the session its agent is in", async () => {
    const { owner, report } = sideBySide();
    await owner.hold(LAUNCHED);
    await report("left", "L1");
    await report("born", "L1");
    // The host replays the left session's cached request.
    expect(owner.claimOf({ sessionId: sid("left"), pid: AGENT }, "L1")).toEqual(
      {
        sid: "born",
        pid: LAUNCHED_PID,
      },
    );
  });
});
