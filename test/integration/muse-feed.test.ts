// [LAW:verifiable-goals] What the Muse feeder's pass relays: each session a
// process it was started for is in now, from the directory that session
// works in. A session `/new` ended in a process that runs on is relayed no
// more, so that process's reports name only the session it moved to.

import fs from "node:fs";
import os from "node:os";
import path from "node:path";

import { PROCESS_MAIN } from "../helpers/process-main";
import { heldClock } from "../helpers/held-clock";
import {
  fakeLauncher,
  turns,
} from "../../scripts/lib/draw-fixtures/fake-launcher";
import { exits, program } from "../../src/proc/spawner-fake";
import { fakeProbe } from "../../src/proc/process-probe-fake";
import { OWNER_CONTEXT } from "../../src/proc/launcher";
import { museFeed } from "../../src/muse-feed";
import type { Named } from "../../src/feeder/place";
import { museRecord as line } from "../helpers/muse-log";
import { startToken } from "../../src/proc/process-fingerprint";

const MUSE_PID = 99840;
// When the Muse process MUSE_PID began, in whole seconds as its start time
// spells it, and when its sessions' logs named it, after that.
const MUSE_BEGAN_MS = Date.UTC(2026, 11, 20, 21, 56, 7);
const NAMED_AT_MS = MUSE_BEGAN_MS + 3_953;

// A Muse session's log, in 1.5's records, as the process MUSE_PID wrote it
// from `dir`, naming that process at `namedAtMs`.
const sessionLog = (
  id: string,
  dir: string,
  ended: boolean,
  namedAtMs = NAMED_AT_MS,
): string =>
  [
    line("runtime.session.metadata", {
      kind: "metadata",
      record: {
        workspace_root: dir,
        provider_id: "meta",
        model_id: "muse-wonder-1.0",
      },
    }),
    line(
      "runtime.session.route_facts",
      { kind: "route_facts", record: { cwd: dir, pid: MUSE_PID } },
      // Muse stamps records in microseconds.
      { recorded_at: namedAtMs * 1000 },
    ),
    line("session.opened.observed", {
      kind: "session_opened",
      record: { session_id: id, resume: false },
    }),
    ...(ended
      ? [
          line("session.end", {
            kind: "session_end",
            record: { session_id: id, exit_reason: "clean" },
          }),
        ]
      : []),
  ].join("\n");

const startedAt = (ms: number): readonly Named[] => [
  { pid: MUSE_PID, startTime: startToken(ms / 1000) },
];
const STARTED = startedAt(MUSE_BEGAN_MS);

// A feeder over Muse's data directory `root`, whose Muse process MUSE_PID
// runs, on a clock the case moves.
function feeder(root: string) {
  const sessions = path.join(root, "sessions");
  const write = (id: string, log: string) => {
    fs.mkdirSync(path.join(sessions, "2026", "12", "20", id), {
      recursive: true,
    });
    fs.writeFileSync(
      path.join(sessions, "2026", "12", "20", id, "session.jsonl"),
      log,
    );
  };
  const clock = heldClock(new Date(0));
  const fake = fakeLauncher(clock, {
    ...PROCESS_MAIN,
    inherited: { PATH: "/bin" },
    signal: new AbortController().signal,
  });
  fake.spawner.program(program("node"), exits(0));
  const probe = fakeProbe();
  probe.start(MUSE_PID, null);
  const logged: string[] = [];
  const run = museFeed(
    {
      host: { env: {}, home: root, tmp: root },
      launcher: fake.launcher,
      probe,
      clock,
    },
    {
      dataDir: root,
      transcripts: path.join(root, "transcripts"),
      clientEntry: "client.mjs",
      clientBin: "node",
      clientPreArgs: [],
      tmuxEnvForPane: async () => undefined,
      launchContext: OWNER_CONTEXT,
      log: (level, message) => void logged.push(`${level} ${message}`),
    },
  );
  // One pass over the processes given.
  const pass = async (running: readonly Named[] = STARTED): Promise<void> => {
    await run.pass(running);
    await turns();
  };
  return { write, clock, fake, logged, pass, sessions, run };
}

test("relays only the session its process is in now, from that session's directory", async () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "ccb-muse-feed-unit-"));
  try {
    const { write, fake, pass } = feeder(root);
    write("left", sessionLog("left", "/work/before", true));
    write("current", sessionLog("current", "/work/after", false));
    await pass();
    const delivered = fake.started();
    expect(delivered).toHaveLength(1);
    expect(delivered[0]!.options.cwd).toBe("/work/after");
    expect(JSON.parse(delivered[0]!.stdin)).toMatchObject({
      session_id: "current",
      cwd: "/work/after",
      feeder: { name: "muse", pid: MUSE_PID },
    });
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});

// [LAW:carrying-cost] A log is read again only once it has been written
// again, and then what it says now is what is relayed.
test("relays what a session's log says once it is written again", async () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "ccb-muse-feed-unit-"));
  try {
    const { write, fake, pass } = feeder(root);
    write("current", sessionLog("current", "/work/after", false));
    await pass();
    await pass();
    expect(fake.started()).toHaveLength(1);
    write(
      "current",
      [
        sessionLog("current", "/work/after", false),
        line("session.name.changed", {
          new_name: "woodland",
          session_id: "current",
        }),
      ].join("\n"),
    );
    await pass();
    const delivered = fake.started();
    expect(delivered).toHaveLength(2);
    expect(JSON.parse(delivered[1]!.stdin)).toMatchObject({
      session_name: "woodland",
    });
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});

// A session's log that said it ended is not read again until it is written
// again, as `muse resume` writes it when it opens the session once more.
test("relays an ended session again once its log says it was resumed", async () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "ccb-muse-feed-unit-"));
  try {
    const { write, fake, pass } = feeder(root);
    write("current", sessionLog("current", "/work/after", true));
    await pass();
    await pass();
    expect(fake.started()).toHaveLength(0);
    write(
      "current",
      [
        sessionLog("current", "/work/after", true),
        line("session.opened.observed", {
          kind: "session_opened",
          record: { session_id: "current", resume: true },
        }),
      ].join("\n"),
    );
    await pass();
    expect(fake.started()).toHaveLength(1);
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});

// [LAW:no-silent-failure] A completion whose usage the feeder cannot read is
// missing from the bar's counts, so the feeder's log says which, and why,
// once however many times it reads the log.
test("says once that a completion's usage could not be read", async () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "ccb-muse-feed-unit-"));
  try {
    const { write, logged, pass } = feeder(root);
    write(
      "current",
      [
        sessionLog("current", "/work/after", false),
        line(
          "runtime.session",
          {
            kind: "run",
            run_id: "r1",
            event: {
              kind: "model_completed",
              usage: { input_tokens: 293, cache_read_tokens: 44916 },
            },
          },
          { sequence: 9, recorded_at: 1796805880563785 },
        ),
      ].join("\n"),
    );
    await pass();
    await pass();
    await pass();
    expect(logged.filter((entry) => entry.startsWith("warn"))).toEqual([
      "warn muse-feed: session current: model completion 9 counts 293 input tokens, fewer than the 44916 its cache read and wrote; its tokens are not counted",
    ]);
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});

// [LAW:one-source-of-truth] A delivery carries no config of the feeder's
// and no pane but its session's own: a launched session's config comes from
// its launch, any other session's is the default.
test("delivers in the feeder's own environment, with the session's pane and no config", async () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "ccb-muse-feed-unit-"));
  try {
    const { write, fake, pass } = feeder(root);
    write("current", sessionLog("current", "/work/after", false));
    await pass();
    const [delivered] = fake.started();
    expect(delivered!.args).toEqual(["client.mjs"]);
    expect(delivered!.options.env).not.toHaveProperty("TMUX");
    expect(delivered!.options.env).not.toHaveProperty("CC_CANDYBAR_CONFIG");
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});

// Only a process the feeder was started for is relayed. One with no start is
// said once and relayed as soon as a start names it, though its log is
// unwritten since.
test("relays only a process it was started for, and one once a start names it", async () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "ccb-muse-feed-unit-"));
  try {
    const { write, fake, logged, pass } = feeder(root);
    write("current", sessionLog("current", "/work/after", false));
    await pass([]);
    await pass([]);
    expect(fake.started()).toHaveLength(0);
    expect(logged.filter((entry) => entry.includes("has no start"))).toEqual([
      `info muse-feed: session current's process ${MUSE_PID} has no start, so it is not relayed`,
    ]);
    await pass();
    expect(fake.started()).toHaveLength(1);
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});

// [LAW:no-silent-failure] Only a root that is not there is no sessions yet,
// said once as that, so a feeder on another data directory is seen; one that
// cannot be read is said, once, as a failure.
test("says once a sessions directory it cannot read, and once that there are no logs yet", async () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "ccb-muse-feed-unit-"));
  try {
    const { logged, pass, sessions } = feeder(root);
    await pass();
    await pass();
    expect(logged).toEqual([
      `info muse-feed: no session logs under ${sessions} yet`,
    ]);
    fs.mkdirSync(sessions, { mode: 0o000 });
    await pass();
    await pass();
    fs.chmodSync(sessions, 0o700);
    expect(
      logged.filter((entry) => entry.includes("cannot read")),
    ).toHaveLength(1);
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});

// [LAW:nothing-unseen] A daemon that stays down costs the log one line, not
// one a delivery, and the log says when deliveries land again.
test("says a failing delivery once until one succeeds, and that they succeed again", async () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "ccb-muse-feed-unit-"));
  try {
    const { write, fake, logged, pass, run, clock } = feeder(root);
    // Each delivery begun, run to its end.
    const settle = async (): Promise<void> => {
      await clock.settle(1);
      await turns();
      await run.settled();
    };
    fake.spawner.program(program("node"), exits(1, "", "no daemon"));
    for (const name of ["a", "b", "c"]) {
      write("current", sessionLog("current", `/work/${name}`, false));
      await pass();
      await settle();
    }
    expect(fake.started()).toHaveLength(3);
    const failed = logged.filter((l) => l.includes("delivery failed"));
    expect(failed).toHaveLength(1);
    expect(failed[0]).toMatch(/^warn .*no daemon/);
    fake.spawner.program(program("node"), exits(0));
    write("current", sessionLog("current", "/work/d", false));
    await pass();
    await settle();
    expect(logged.filter((l) => l.includes("succeed again"))).toEqual([
      "info muse-feed: session current: deliveries succeed again",
    ]);
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});

// [LAW:one-source-of-truth] A crashed Muse leaves a log that never says it
// ended, naming a pid a later Muse started for this feeder can hold. That
// later process began after the old log named the pid, so the old session
// is another process's and draws no bar; the new one draws its own. A feeder
// started after the crash never relayed the old session, so the log says why.
test("relays only the new session when a later Muse process holds a crashed session's pid", async () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "ccb-muse-feed-unit-"));
  try {
    const { write, fake, logged, pass } = feeder(root);
    write("crashed", sessionLog("crashed", "/work/before", false));
    const laterMs = NAMED_AT_MS + 3_600_000;
    write(
      "current",
      sessionLog("current", "/work/after", false, laterMs + 2_000),
    );
    await pass(startedAt(laterMs));
    await pass(startedAt(laterMs));
    expect(fake.started().map((d) => JSON.parse(d.stdin).session_id)).toEqual([
      "current",
    ]);
    expect(logged.filter((entry) => entry.includes("crashed"))).toEqual([
      `info muse-feed: session crashed is not relayed: its process ${MUSE_PID} was replaced by one started after its log named it`,
    ]);
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});

// A pid reused within one step of a running feeder arrives as two starts
// until the stale one is dropped. Whichever is listed last, the later start
// holds the pid, so the relayed session retires and the new one is relayed.
test.each([
  ["listed first", (stale: Named, fresh: Named) => [fresh, stale]],
  ["listed last", (stale: Named, fresh: Named) => [stale, fresh]],
])(
  "retires a relayed session when a second start for its pid began after its log named it, the later %s",
  async (_, order) => {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), "ccb-muse-feed-unit-"));
    try {
      const { write, fake, logged, pass } = feeder(root);
      write("crashed", sessionLog("crashed", "/work/before", false));
      await pass();
      const laterMs = NAMED_AT_MS + 3_600_000;
      write(
        "current",
        sessionLog("current", "/work/after", false, laterMs + 2_000),
      );
      await pass(order(STARTED[0]!, startedAt(laterMs)[0]!));
      expect(fake.started().map((d) => JSON.parse(d.stdin).session_id)).toEqual(
        ["crashed", "current"],
      );
      expect(logged.filter((entry) => entry.includes("crashed"))).toContain(
        `info muse-feed: session crashed ended (its process ${MUSE_PID} was replaced by one started after its log named it); its bar retires with the daemon's sweep`,
      );
    } finally {
      fs.rmSync(root, { recursive: true, force: true });
    }
  },
);

// A log that says it ended is over for that reason, whichever process holds
// its pid now, and the log does not call it replaced.
test("does not call an ended session replaced when a later process holds its pid", async () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "ccb-muse-feed-unit-"));
  try {
    const { write, fake, logged, pass } = feeder(root);
    write("old", sessionLog("old", "/work/before", true));
    await pass(startedAt(NAMED_AT_MS + 3_600_000));
    expect(fake.started()).toEqual([]);
    expect(logged.filter((entry) => entry.includes("replaced"))).toEqual([]);
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});

// A session whose process began before its log named it is that process's
// for as long as it runs: it is delivered again on the heartbeat, pass after
// pass, and nothing says it was replaced.
test("keeps relaying a session whose process wrote its log, for as long as it runs", async () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "ccb-muse-feed-unit-"));
  try {
    const { write, fake, logged, pass, clock } = feeder(root);
    write("current", sessionLog("current", "/work/after", false));
    await pass();
    clock.advance(60_000);
    await pass();
    expect(fake.started()).toHaveLength(2);
    expect(logged.filter((entry) => entry.includes("replaced"))).toEqual([]);
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});

// [LAW:no-silent-failure] A start time this build cannot read says nothing
// of when its process began, so its session is relayed as the process that
// wrote it, and the log says so once.
test("relays a session whose process's start time cannot be read, and says so once", async () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "ccb-muse-feed-unit-"));
  try {
    const { write, fake, logged, pass } = feeder(root);
    write("current", sessionLog("current", "/work/after", false));
    const unread = [{ pid: MUSE_PID, startTime: "muse" }];
    await pass(unread);
    await pass(unread);
    expect(fake.started()).toHaveLength(1);
    expect(logged.filter((entry) => entry.includes("cannot be read"))).toEqual([
      `warn muse-feed: process ${MUSE_PID}'s start time "muse" cannot be read, so a session naming it is relayed without knowing whether that process wrote its log`,
    ]);
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});
