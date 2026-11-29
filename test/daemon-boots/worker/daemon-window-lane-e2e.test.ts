import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import {
  fakeLauncher,
  type FakeLauncher,
} from "../../../scripts/lib/draw-fixtures/fake-launcher";
import { logLines } from "../../../scripts/lib/daemon/log";
import { SOURCE_PANE_CLOSED } from "../../../src/bar-window/exit";
import { until } from "../../../scripts/lib/until";
import type { TmuxServerObserver } from "../../../src/daemon/tmux-server-observer";
import { daemonClock } from "../../../src/host";
import {
  exits,
  readsStdin,
  type Behaviour,
} from "../../../src/proc/spawner-fake";
import { render } from "../../helpers/daemon-e2e";
import {
  startDaemon,
  type InWorkerDaemon,
} from "../../helpers/in-worker-daemon";
import { prepareIsolatedDaemonEnv } from "../../helpers/spawn-isolated-daemon";

type Events = Parameters<TmuxServerObserver["observe"]>[1];

const socket = "/tmp/window-lane-e2e";
const sid = "window-lane";
const isFollower = (args: readonly string[]) => args.includes("bar-window");

// [LAW:behavior-not-structure] The window lane alone, no pane lane and no
// watched feed: its follower hears its tmux server only through the host.
async function windowLane(
  follower: Behaviour,
  body: (lane: {
    env: NodeJS.ProcessEnv;
    // The session's statusline request, as Claude sends it from its pane.
    speak: () => Promise<unknown>;
    observed: Map<string, Events>;
    followers: () => ReturnType<FakeLauncher["started"]>;
    behave: (behaviour: Behaviour) => void;
  }) => Promise<void>,
) {
  const isolated = prepareIsolatedDaemonEnv("ccb-window-lane");
  const projectDir = mkdtempSync(path.join(os.tmpdir(), "ccb-window-lane-"));
  let daemon: InWorkerDaemon | undefined;
  try {
    const config = path.join(projectDir, "bar.json5");
    writeFileSync(
      config,
      `{ globals: { experimentalWindow: true }, segments: { mark: { template: 'mark' } }, root: { h: ['mark'] } }`,
    );
    const observed = new Map<string, Events>();
    let launcher: FakeLauncher | undefined;
    const clock = daemonClock();
    daemon = startDaemon(isolated.env, {
      clock,
      nativeWindowSupported: true,
      tmuxObserver: () => ({
        observe(socket, events) {
          observed.set(socket, events);
          return () => {};
        },
      }),
      launcher: (owner) => {
        launcher = fakeLauncher(clock, owner);
        launcher.spawner.program((_bin, args) => isFollower(args), follower);
        return launcher.launcher;
      },
    });
    const speak = () =>
      render(
        daemon!,
        sid,
        projectDir,
        { tmux: { socket, pane: "%7", truecolor: null } },
        ["cc-candybar", "--config", config],
      );
    await speak();
    await until(() => observed.has(socket), "the follower's server observed");
    await body({
      env: isolated.env,
      speak,
      observed,
      followers: () =>
        launcher!.started().filter((spawn) => isFollower(spawn.args)),
      behave: (behaviour) =>
        launcher!.spawner.program((_bin, args) => isFollower(args), behaviour),
    });
  } finally {
    await daemon?.stop();
    rmSync(projectDir, { recursive: true, force: true });
    isolated.removeTmpDirs();
  }
}

const logged = (env: NodeJS.ProcessEnv, text: string) =>
  until(
    () => logLines(env).some((line) => line.includes(text)),
    `the log says: ${text}`,
  );

const read = (events: Events, width: number) =>
  events.snapshot(
    `B 9\nP %7 $0 1 1 0 1 1 10 /dev/pts/1\nL %7|$0|@0|0|0|${width}|24|0|1\nE 9`,
  );

test("a window follower's tmux server is observed by the host, whose layout changes and loss reach it and whose loss shows on the bar", async () => {
  await windowLane(
    readsStdin("until-end"),
    async ({ env, observed, followers }) => {
      const follower = () => followers()[0];
      await until(() => follower() !== undefined, "a window follower started");
      expect(follower()!.args).toEqual(expect.arrayContaining([socket, "%7"]));

      const wakes = () =>
        follower()!.stdin.split('{"kind":"tmux"}\n').length - 1;
      read(observed.get(socket)!, 80);
      await until(
        () => wakes() === 1,
        "the host's first read reached the follower",
      );
      // A read that moved nothing the follower lays out from wakes nothing, so
      // only the next read's change reaches it.
      read(observed.get(socket)!, 80);
      read(observed.get(socket)!, 90);
      await until(() => wakes() === 2, "a layout change reached the follower");
      expect(wakes()).toBe(2);

      observed.get(socket)!.lost("server exited");
      await until(() => wakes() === 3, "the loss reached the follower");
      await logged(
        env,
        `window sid="${sid}" The host cannot observe this tmux server: server exited`,
      );
    },
  );
});

test("a session parked on its follower's report that Claude's pane closed follows again once it speaks from a pane the host reads", async () => {
  await windowLane(
    exits(SOURCE_PANE_CLOSED),
    async ({ env, observed, followers, behave, speak }) => {
      // The host has read nothing there yet, so nothing contradicts the report.
      await logged(env, `window sid="${sid}" Claude's tmux pane closed`);
      expect(followers()).toHaveLength(1);
      behave(readsStdin("until-end"));
      // The session speaks while the host reads no pane for it: it waits.
      await speak();
      expect(followers()).toHaveLength(1);
      read(observed.get(socket)!, 80);
      await until(
        () => followers().length === 2,
        "a follower started again for the pane the host read",
      );
    },
  );
});
