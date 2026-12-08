import { relocateRenderer } from "../../helpers/packaged-runtime";
import fs from "node:fs";
import path from "node:path";
import { rendererBootGate } from "../../helpers/renderer-boot-gate";
import { decodeAnsi } from "@promptctl/rich-js";
import { daemonArgs } from "../../../src/daemon/acquire";
import {
  openFrameStream,
  type StreamEnd,
} from "../../../src/daemon/client-frames";
import { fieldOf, valueOf } from "../../../src/utils/logfmt";
import { frameRequest, renderBody } from "../../helpers/daemon-e2e";
import { logLines } from "../../../scripts/lib/daemon/log";
import { TEST_ENV } from "../../helpers/session-environment";
import { prepareIsolatedDaemonEnv, spawnDaemonWithEnv } from "../../helpers/spawn-isolated-daemon";
import {
  eventually,
  testChanges,
  testDir,
} from "../../helpers/test-end";
import { readProbe, readsOf } from "../../helpers/daemon-read-probe";
import { applyWatchWrite, untilWritten, type WatchWrite } from "../../helpers/reload-signal";

test.each(["valid", "invalid"] as const)(
  "two renderers keep one managed watch across a restart with %s config input",
  sharedStorageAcrossRestart,
  30_000,
);

async function sharedStorageAcrossRestart(configAtRestart: "valid" | "invalid") {
  const isolated = prepareIsolatedDaemonEnv("ccb-managed");
  const root = fs.realpathSync(testDir("ccb-managed-plugin-"));
  const bundle = path.resolve("dist/index.mjs");
  const namedBundle = path.join(root, "named-bundle.mjs");
  const entry = path.join(root, "worktree.mjs");
  const definition = path.join(root, "p", "plugin.json5");
  const folder = path.join(root, "p", "session");
  const bootstrap = "managed-watch-readiness";
  const primary = "managed-main";
  const worktree = "managed-worktree";
  const ioLog = path.join(root, "reads.jsonl");
  const probe = path.join(root, "reads.cjs");
  const env = {
    ...isolated.env,
    NODE_OPTIONS: [isolated.env.NODE_OPTIONS, `--require=${probe}`]
      .filter(Boolean)
      .join(" "),
    HOME: root,
    CLAUDE_CONFIG_DIR: path.join(root, "claude"),
    XDG_DATA_HOME: path.join(root, "data"),
    XDG_DATA_DIRS: path.join(root, "packaged"),
  };
  const log = () => logLines(env);
  const watches = (lines: readonly string[], state: "opened" | "closed") =>
    lines.filter((line) =>
      line.includes(`] dir watch ${state} path=${valueOf(folder)} `),
    );
  const sourceFile = (session: string) =>
    path.join(folder, `${session}.json`);
  const reads = (lines: readonly string[], session: string) =>
    lines.filter((line) =>
      line.includes(
        `] plugin storage refresh file=${valueOf(sourceFile(session))} `,
      ),
    );
  const declares = (lines: readonly string[], session: string) =>
    lines.filter((line) =>
      line.includes(`] session declared sid=${JSON.stringify(session)} `),
    );
  const config = (session: string) => path.join(root, `${session}.json5`);
  const configure = (session: string, needsPlugin: boolean) =>
    fs.writeFileSync(
      config(session),
      JSON.stringify({
        globals: { renderer: "juiced" },
        ...(needsPlugin ? { plugins: [definition] } : {}),
        segments: { removed: { template: `removed ${session}` } },
        root: { h: [needsPlugin ? "plugins.p.marker" : "removed"] },
      }),
    );
  // The plugin writer's contract is to publish a complete JSON document by rename.
  const document = (session: string, marker: string): WatchWrite => ({
    path: sourceFile(session), text: JSON.stringify({ marker }), method: "replace",
  });
  const write = (session: string, marker: string) =>
    applyWatchWrite(document(session, marker));
  const stopFeeds: (() => void)[] = [];
  try {
    for (const dir of [
      path.dirname(definition),
      env.CLAUDE_CONFIG_DIR,
      env.XDG_DATA_HOME,
      env.XDG_DATA_DIRS,
    ]) {
      fs.mkdirSync(dir, { recursive: true });
    }
    fs.writeFileSync(
      definition,
      `{
    sources: { status: { scope: "session", refresh: { watch: true }, read: { file: { json: true } } } },
    segments: { marker: { template: "{{ .plugins.p.status.marker }}" } }
  }`,
    );
    // Seed both files before the daemon owns a watch. Every subsequent write
    // is a single publication with a distinct marker and an observable read.
    fs.mkdirSync(folder);
    configure(bootstrap, true);
    for (const session of [primary, worktree]) {
      configure(session, true);
      write(session, `initial ${session}`);
    }
    readProbe(probe, ioLog, {
      [definition]: ["payload"],
      [config(primary)]: ["payload"],
      [config(worktree)]: ["payload"],
      [sourceFile(primary)]: ["readFile"],
      [sourceFile(worktree)]: ["readFile"],
    });
    fs.copyFileSync(bundle, namedBundle);
    relocateRenderer(bundle, namedBundle);
    const gate = await rendererBootGate(
      entry,
      namedBundle,
      path.join(isolated.stateDir, "gate"),
    );
    const daemon = await spawnDaemonWithEnv(env, (inherited) => ({
      bin: process.execPath,
      args: daemonArgs(bundle, inherited),
    }));
    const refreshed = (lines: readonly string[], session: string, trigger: "first" | "change") =>
      reads(lines, session).some(line => fieldOf(line, "by") === trigger && fieldOf(line, "outcome") === "ok");
    const requestSession = async (session: string) => {
      const request = {
        ...renderBody(session, root, { termCols: 300 }, [
          "cc-candybar",
          "--config-only",
          config(session),
        ]),
        ...(session === worktree && {
          env: { ...TEST_ENV, CC_CANDYBAR_NAME: "worktree" },
          client: { kind: "node" as const, bundle: entry, source: null },
        }),
      };
      await frameRequest(isolated.sockPath, request);
    };
    await requestSession(bootstrap);
    await eventually(() => reads(log(), bootstrap).some(line => fieldOf(line, "by") === "first"),
      "the startup session to subscribe to its managed file");
    // Only the startup session subscribes while the native stream arms. A
    // named or unnamed event refreshes its file, and its own by=change log
    // acknowledges delivery. Neither file whose reads we count has a reader.
    await untilWritten(document(bootstrap, "listening"), () => refreshed(log(), bootstrap, "change"),
      "a change through the real shared directory watch");
    for (const session of [primary, worktree]) await requestSession(session);

    // From here on both views are driven by real subscriptions and writes.
    const feeds = testChanges();
    const follow = (session: string) => {
      const frames = new Set<string>();
      let ended: StreamEnd | undefined;
      const stream = openFrameStream(
        isolated.sockPath,
        session,
        "statusline",
        (frame) => {
          if (
            frame.ok &&
            "output" in frame &&
            typeof frame.output === "string"
          ) {
            frames.add(decodeAnsi(frame.output).plain);
            feeds.notify();
          }
        },
        (reason) => {
          ended = reason;
          feeds.notify();
        },
      );
      stopFeeds.push(() => stream.close());
      return (marker: string) => {
        if (ended !== undefined)
          throw new Error(`feed ${session} ended: ${JSON.stringify(ended)}`);
        return [...frames].some((frame) => frame.includes(marker));
      };
    };
    const mainFeed = follow(primary);
    const namedFeed = follow(worktree);
    await eventually(() => {
      const initial = log();
      return mainFeed(`initial ${primary}`) && namedFeed(`initial ${worktree}`) &&
        [primary, worktree].every(session => refreshed(initial, session, "first"));
    }, "both feeds and refresh logs to acknowledge their pre-existing documents");
    configure(bootstrap, false);
    await eventually(() => declares(log(), bootstrap).some(line => Number(fieldOf(line, "released")) > 0),
      "the startup session to release its source while both renderers retain the watch");
    if (configAtRestart === "invalid") {
      const since = log().length;
      fs.writeFileSync(config(worktree), "{ invalid:");
      await eventually(
        () =>
          log()
            .slice(since)
            .some(
              (line) =>
                line.includes("config loaded ") &&
                fieldOf(line, "state") === "failed" &&
                fieldOf(line, "files").includes(config(worktree)),
            ),
        "the live worktree to report its invalid config",
      );
      write(worktree, "last good before restart");
      await eventually(
        () => namedFeed("last good before restart") && refreshed(log().slice(since), worktree, "change"),
        "the retained plugin to read and draw after the load error",
      );
    }
    const before = log();
    const beforeIO = readsOf(ioLog).length;
    expect(watches(before, "opened")).toHaveLength(1);
    expect(watches(before, "closed")).toHaveLength(0);
    const started = /renderer worktree\[1\] started pid=(\d+)/.exec(
      before.join("\n"),
    );
    const pid = Number(started?.[1]);
    if (!Number.isSafeInteger(pid) || pid <= 1 || pid === daemon.child.pid) {
      throw new Error("expected the named renderer's live child pid");
    }
    gate.hold();
    process.kill(pid, "SIGKILL");
    await eventually(
      () =>
        log().some((line) =>
          line.includes("renderer worktree[1] killed by SIGKILL"),
        ),
      "the host to observe the named renderer crash",
    );
    const duringRestart = () => log().slice(before.length);
    for (const session of [primary, worktree])
      write(session, `changed ${session}`);
    await eventually(
      () => {
        const log = duringRestart();
        return (
          mainFeed(`changed ${primary}`) &&
          reads(log, worktree).length > 0 &&
          reads(log, primary).length > 0
        );
      },
      "both managed files refreshed before the replacement boots",
    );
    await gate.held();
    const beforeBoot = duringRestart();
    expect(reads(beforeBoot, worktree)).toHaveLength(1);
    expect(reads(beforeBoot, primary)).toHaveLength(1);
    expect(
      beforeBoot.some((line) =>
        line.includes("renderer worktree[2] started"),
      ),
    ).toBe(false);
    gate.release();
    await feeds.waitFor(
      () => namedFeed(`changed ${worktree}`),
      "the restarted renderer to push the managed value without a new request",
    );
    const recovered = log();
    // Both renderer processes inherit the same probe. Every physical read
    // since the crash belongs to the host and to a changed session file.
    const recoveryReads = readsOf(ioLog).slice(beforeIO);
    const hostPid = daemon.child.pid;
    expect(recoveryReads).toEqual(
      expect.arrayContaining(
        [primary, worktree].map((session) => ({
          file: sourceFile(session),
          pid: hostPid,
          operation: "readFile",
        })),
      ),
    );
    expect(recoveryReads).toHaveLength(2);
    expect(watches(recovered, "opened")).toHaveLength(1);
    expect(watches(recovered, "closed")).toHaveLength(0);

    configure(worktree, false);
    await eventually(
      () =>
        namedFeed(`removed ${worktree}`) &&
        declares(log().slice(recovered.length), worktree).some(
          (line) => Number(fieldOf(line, "released")) > 0,
        ),
      "the named renderer to drop its managed source",
    );
    const remaining = log();
    expect(watches(remaining, "closed")).toHaveLength(0);
    const beforeWrite = readsOf(ioLog).length;
    write(primary, "remaining consumer");
    await eventually(
      () =>
        mainFeed("remaining consumer") &&
        reads(log().slice(remaining.length), primary).length > 0,
      "the primary feed to observe a new atomic write after its sibling leaves",
    );
    expect(reads(log().slice(remaining.length), primary)).toHaveLength(1);

    expect(readsOf(ioLog).slice(beforeWrite)).toEqual([
      {
        file: sourceFile(primary),
        pid: daemon.child.pid,
        operation: "readFile",
      },
    ]);
    configure(primary, false);
    await eventually(
      () =>
        mainFeed(`removed ${primary}`) &&
        watches(log(), "closed").length >= 1,
      "the last consumer to release its one managed watch",
    );
    const final = log();
    expect(watches(final, "opened")).toHaveLength(1);
    expect(watches(final, "closed")).toHaveLength(1);
    // The only mutation since the crash is the intentional removal above.
    expect(declares(remaining.slice(before.length), worktree)).toHaveLength(
      1,
    );
    expect(
      reads(final.slice(before.length, remaining.length), worktree),
    ).toHaveLength(1);

    // A subsequent declaration must also work from an empty storage root.
    // Moving the released fixture preserves its previous contents and leaves
    // creation of the new session directory entirely to the real host.
    fs.renameSync(folder, path.join(root, "released-session-storage"));
    configure(primary, true);
    await eventually(
      () => fs.existsSync(folder) && watches(log().slice(final.length), "opened").length === 1,
      "the host to provision and watch the missing plugin storage directory",
    );
    await untilWritten(document(primary, "first in fresh storage"), () => mainFeed("first in fresh storage"),
      "the first publication in the newly provisioned directory to reach the bar");
  } finally {
    for (const stop of stopFeeds) stop();
  }
}
