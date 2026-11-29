import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import {
  fakeLauncher,
  type FakeLauncher,
} from "../../../scripts/lib/draw-fixtures/fake-launcher";
import { logLines } from "../../../scripts/lib/daemon/log";
import { until } from "../../../scripts/lib/until";
import type { TmuxServerObserver } from "../../../src/daemon/tmux-server-observer";
import { daemonClock } from "../../../src/host";
import { readsStdin } from "../../../src/proc/spawner-fake";
import { render } from "../../helpers/daemon-e2e";
import {
  startDaemon,
  type InWorkerDaemon,
} from "../../helpers/in-worker-daemon";
import { prepareIsolatedDaemonEnv } from "../../helpers/spawn-isolated-daemon";

type Events = Parameters<TmuxServerObserver["observe"]>[1];

// [LAW:behavior-not-structure] The window lane alone, no pane lane and no
// watched feed: its follower hears its tmux server only through the host.
test("a window follower's tmux server is observed by the host, whose layout changes and loss reach it and whose loss shows on the bar", async () => {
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
    const isFollower = (args: readonly string[]) => args.includes("bar-window");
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
        launcher.spawner.program(
          (_bin, args) => isFollower(args),
          readsStdin("until-end"),
        );
        return launcher.launcher;
      },
    });
    const sid = "window-lane";
    const socket = "/tmp/window-lane-e2e";
    await render(
      daemon,
      sid,
      projectDir,
      { tmux: { socket, pane: "%7", truecolor: null } },
      ["cc-candybar", "--config", config],
    );
    await until(() => observed.has(socket), "the follower's server observed");
    const follower = () =>
      launcher?.started().find((spawn) => isFollower(spawn.args));
    await until(() => follower() !== undefined, "a window follower started");
    expect(follower()!.args).toEqual(expect.arrayContaining([socket, "%7"]));

    const wakes = () => follower()!.stdin.split('{"kind":"tmux"}\n').length - 1;
    const read = (width: number) =>
      observed
        .get(socket)!
        .snapshot(
          `B 9\nP %7 $0 1 1 0 1 1 10 /dev/pts/1\nL %7|$0|@0|0|0|${width}|24|0|1\nE 9`,
        );
    read(80);
    await until(
      () => wakes() === 1,
      "the host's first read reached the follower",
    );
    // A read that moved nothing the follower lays out from wakes nothing, so
    // only the next read's change reaches it.
    read(80);
    read(90);
    await until(() => wakes() === 2, "a layout change reached the follower");
    expect(wakes()).toBe(2);

    observed.get(socket)!.lost("server exited");
    await until(() => wakes() === 3, "the loss reached the follower");
    await until(
      () =>
        logLines(isolated.env).some((line) =>
          line.includes(
            `window sid="${sid}" The host cannot observe this tmux server: server exited`,
          ),
        ),
      "the session's window issue names the lost observer",
    );
  } finally {
    await daemon?.stop();
    rmSync(projectDir, { recursive: true, force: true });
    isolated.removeTmpDirs();
  }
});
