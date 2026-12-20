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
import { runMuseFeed } from "../../src/muse-feed";

const MUSE_PID = 99840;

const line = (payload_type: string, payload: unknown): string =>
  JSON.stringify({ payload_type, payload });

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

test("relays only the session its process is in now, from that session's directory", async () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "ccb-muse-feed-unit-"));
  try {
    const sessions = path.join(root, "sessions");
    const write = (id: string, dir: string, ended: boolean) => {
      fs.mkdirSync(path.join(sessions, "2026", "12", "20", id), {
        recursive: true,
      });
      fs.writeFileSync(
        path.join(sessions, "2026", "12", "20", id, "session.jsonl"),
        sessionLog(id, dir, ended),
      );
    };
    write("left", "/work/before", true);
    write("current", "/work/after", false);

    const clock = heldClock(new Date(0));
    const fake = fakeLauncher(clock, {
      ...PROCESS_MAIN,
      inherited: { PATH: "/bin" },
      signal: new AbortController().signal,
    });
    fake.spawner.program(program("node"), exits(0));
    const probe = fakeProbe();
    probe.start(MUSE_PID, null);
    await runMuseFeed(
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
        once: true,
        tmuxEnvForPane: async () => undefined,
        launchContext: OWNER_CONTEXT,
        log: () => {},
      },
    );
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
