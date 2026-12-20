// [LAW:verifiable-goals] What the Muse feeder relays: each session its
// process is in now, from the directory that session works in. A session
// `/new` ended in a process that runs on is relayed no more, so that
// process's reports name only the session it moved to.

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
import { museFeedOptions, runMuseFeed } from "../../src/muse-feed";
import { museRecord as line } from "../helpers/muse-log";

const MUSE_PID = 99840;

// A Muse session's log, in 1.5's records, as the process MUSE_PID wrote it
// from `dir`.
const sessionLog = (id: string, dir: string, ended: boolean): string =>
  [
    line("runtime.session.metadata", {
      kind: "metadata",
      record: {
        workspace_root: dir,
        provider_id: "meta",
        model_id: "muse-wonder-1.0",
      },
    }),
    line("runtime.session.route_facts", {
      kind: "route_facts",
      record: { cwd: dir, pid: MUSE_PID },
    }),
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

// A feeder over the sessions under `root`, whose Muse process MUSE_PID runs,
// on a clock the case moves.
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
  const run = (once: boolean): Promise<void> =>
    runMuseFeed(
      {
        host: {
          env: { XDG_CACHE_HOME: path.join(root, "cache") },
          home: root,
          tmp: root,
        },
        launcher: fake.launcher,
        probe,
        clock,
      },
      {
        sessionsRoot: sessions,
        clientEntry: "client.mjs",
        clientBin: "node",
        clientPreArgs: [],
        once,
        tmuxEnvForPane: async () => undefined,
        launchContext: OWNER_CONTEXT,
        log: (level, message) => void logged.push(`${level} ${message}`),
      },
    );
  return { write, clock, fake, logged, run };
}

test("relays only the session its process is in now, from that session's directory", async () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "ccb-muse-feed-unit-"));
  try {
    const { write, fake, run } = feeder(root);
    write("left", sessionLog("left", "/work/before", true));
    write("current", sessionLog("current", "/work/after", false));
    await run(true);
    await turns();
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

// [LAW:no-silent-failure] A completion whose usage the feeder cannot read is
// missing from the bar's counts, so the feeder's log says which, and why,
// once however many times it reads the log.
test("says once that a completion's usage could not be read", async () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "ccb-muse-feed-unit-"));
  try {
    const { write, clock, logged, run } = feeder(root);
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
    void run(false);
    await turns();
    await clock.settle(3_000);
    expect(logged.filter((entry) => entry.startsWith("warn"))).toEqual([
      "warn muse-feed: session current: model completion 9 counts 293 input tokens, fewer than the 44916 its cache read and wrote; its tokens are not counted",
    ]);
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test("names a config given relative to where the feeder started by its absolute path", () => {
  const options = (args: readonly string[]) =>
    museFeedOptions(
      args,
      "/home/me/cfg",
      { env: {}, home: "/home/me", tmp: "/tmp" },
      "client.mjs",
      "node",
      [],
      async () => undefined,
      OWNER_CONTEXT,
      () => {},
    ).configPath;
  expect(options(["--config", "bar.json5"])).toBe("/home/me/cfg/bar.json5");
  expect(options(["--config=/etc/bar.json5"])).toBe("/etc/bar.json5");
  expect(options([])).toBeUndefined();
});
