import { writeFileSync } from "node:fs";
import path from "node:path";
import { scriptedPrograms } from "../../scripts/lib/draw-fixtures/fake-launcher";
import { logLines } from "../../scripts/lib/daemon/log";
import type { TmuxServerObserver } from "../../src/daemon/tmux-server-observer";
import { daemonClock } from "../../src/host";
import { tmuxCall } from "../helpers/tmux-guard";
import { render } from "../helpers/daemon-e2e";
import { startDaemon, type InWorkerDaemon } from "../helpers/in-worker-daemon";
import { prepareIsolatedDaemonEnv } from "../helpers/spawn-isolated-daemon";
import { eventually, testDir } from "../helpers/test-end";

type Events = Parameters<TmuxServerObserver["observe"]>[2];

const socket = "/tmp/window-lane-e2e";
const sid = "window-lane";
test("new sessions and alternating pane targets share a single observer without starting placement commands", async () => {
  const isolated = prepareIsolatedDaemonEnv("ccb-window-lane");
  const projectDir = testDir("ccb-window-lane-");
  let daemon: InWorkerDaemon | undefined;
  try {
    const config = path.join(projectDir, "bar.json5");
    writeFileSync(
      config,
      `{ globals: { renderer: "web" }, segments: { mark: { template: 'mark' } }, root: { h: ['mark'] } }`,
    );
    const observed = new Map<string, Events>();
    const clock = daemonClock();
    const { started, launcher } = scriptedPrograms(clock);
    const opened: string[] = [];
    daemon = startDaemon(isolated.env, {
      clock,
      nativeWindowSupported: true,
      tmuxObserver: () => ({
        observe(socket, _format, events) {
          opened.push(socket);
          observed.set(socket, events);
          return { readEarly() {}, close() {} };
        },
      }),
      launcher,
    });
    const speak = (session = sid, pane = "%7") =>
      render(
        daemon!,
        session,
        projectDir,
        { tmux: { socket, pane, server: 9, truecolor: null } },
        ["cc-candybar", "--config", config],
      );
    await speak();
    await eventually(
      () => observed.has(socket),
      "the follower's server observed",
    );
    const log = (message: string) =>
      eventually(
        () => logLines(isolated.env).some((line) => line.includes(message)),
        message,
      );
    const events = observed.get(socket)!;
    const panels = Array.from({ length: 29 }, (_, i) => i + 7);
    const snapshot = (ids: number[]) =>
      events.snapshot(
        [
          "B 9",
          ...ids.flatMap((id) => [
            `W @${id}|b25d,80x24,0,0,${id}|`,
            `P %${id} $0 1 0 1 1 ${id + 10} /dev/pts/${id}`,
            `L %${id}|$0|@${id}|0|0|80|24|0|1|1|`,
            `R %${id} 22:0:23`,
          ]),
          "C $0 terminal",
          "C $9 no-output",
          "E 9",
        ].join("\t"),
      );
    snapshot(panels);
    for (const id of panels.slice(1)) await speak("session-" + id, "%" + id);
    await log('window sid="session-35" pane=%35 printed rows=2');
    await speak(sid, "%8");
    await log('window sid="window-lane" pane=%8 printed rows=2');
    await speak();
    expect(opened).toEqual([socket]);
    expect(started().filter(({ args }) => args.includes("bar-window"))).toEqual(
      [],
    );
    const tmux = started()
      .filter(({ bin }) => bin === "tmux")
      .flatMap(({ args }) =>
        args.includes("if-shell") ? tmuxCall(args).commands : [args],
      );
    expect(
      tmux.filter(
        ([command, flag, format]) =>
          command === "list-clients" ||
          (command === "list-panes" && flag === "-a" && format === "-F"),
      ),
    ).toEqual([]);
    snapshot(panels.slice(1));
    await log(`window sid="${sid}" Claude's tmux pane closed`);
    snapshot(panels);
    await speak();
    await log(`window sid="${sid}" ready`);
    events.lost({ kind: "failed", reason: "server exited" });
    await log(
      `window sid="${sid}" The host cannot observe this tmux server: server exited`,
    );
  } finally {
    await daemon?.stop();
  }
});
