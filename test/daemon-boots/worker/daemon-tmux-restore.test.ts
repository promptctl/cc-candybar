import path from "node:path";
import { writeFileSync } from "node:fs";
import {
  fakeLauncher,
  type FakeLauncher,
} from "../../../scripts/lib/draw-fixtures/fake-launcher";
import { eventually } from "../../helpers/test-end";
import { daemonClock } from "../../../src/host";
import { exits } from "../../../src/proc/spawner-fake";
import {
  BINDING_OPTION,
  PRIOR_OPTION,
  WROTE_OPTION,
  rowOption,
  type Prior,
} from "../../../src/daemon/retired-tmux-status";
import { textOf } from "../../../src/render/frame";
import { configFlag, render } from "../../helpers/daemon-e2e";
import { startDaemon } from "../../helpers/in-worker-daemon";
import { prepareIsolatedDaemonEnv } from "../../helpers/spawn-isolated-daemon";

test("an upgraded host restores its old status layout while drawing the ordinary statusline", async () => {
  const { root, env, sockPath } = prepareIsolatedDaemonEnv("ccb-tmux-restore");
  const socket = path.join(root, "old-tmux");
  const file = path.join(root, "tmux.json5");
  writeFileSync(
    file,
    `{ globals: { renderer: "tmux" }, segments: { mark: { template: 'a mark' } }, root: { h: ['mark'] } }`,
  );
  const marker = `#[fill=terminal]#{${rowOption(0)}}`;
  const original = "user status";
  const originalBinding =
    "bind-key -T root MouseDown1Status select-window -t =";
  const binding = `bind-key -T root MouseDown1Status if-shell -F "#{m:ccb*,#{mouse_status_range}}" "run-shell -b cc-candybar://tmux-status-click/${encodeURIComponent(socket)}/#{s/%//:pane_id}/#{q:mouse_status_range}"`;
  const saved: Prior = {
    owner: sockPath,
    base: 1,
    status: "on",
    formats: { 0: original },
    wrote: { 0: original, 1: marker },
  };
  const clock = daemonClock();
  let programs: FakeLauncher;
  const daemon = startDaemon(env, {
    clock,
    launcher: (owner) => {
      programs = fakeLauncher(clock, owner);
      const answer = (
        command: string,
        predicate: (args: readonly string[]) => boolean,
        stdout = "",
      ) =>
        programs.spawner.program(
          (bin, args) =>
            bin === "tmux" &&
            args[0] === "-S" &&
            args[1] === socket &&
            args[2] === command &&
            predicate(args.slice(2)),
          exits(0, stdout),
        );
      answer("if-shell", (a) => a.includes("#{==:#{pid},71}"), "bar\n");
      answer(
        "list-sessions",
        (a) => a.includes(`#{session_id}\t#{${PRIOR_OPTION}}`),
        `$0\t${JSON.stringify(saved)}\n`,
      );
      answer(
        "show-options",
        (a) => a.includes("status-format[0]"),
        [
          `status 2\nstatus-format[0] ${original}\nstatus-format[1] ${marker}\n`,
          "2\n",
          original + "\n",
          marker + "\n",
          "",
          "",
          "",
          "2\n",
        ].join("ccb:separator\n"),
      );
      answer(
        "show-options",
        (a) => a.includes(BINDING_OPTION),
        JSON.stringify({ owner: sockPath, prior: { line: originalBinding } }),
      );
      answer(
        "list-keys",
        (a) => a.join(" ") === "list-keys -T root",
        binding + "\n",
      );
      answer("set-option", () => true);
      answer("source-file", (a) => a[1] === "-");
      return programs.launcher;
    },
  });
  try {
    expect(
      textOf(
        await render(
          daemon,
          "tmux-restore",
          root,
          { tmux: { socket, server: 71, pane: "%0", truecolor: null } },
          configFlag(file),
        ),
      ),
    ).toContain("a mark");
    const writes = () =>
      programs
        .started()
        .filter(
          (s) =>
            s.bin === "tmux" &&
            ["set-option", "source-file"].includes(s.args[2]!),
        );
    await eventually(
      () =>
        writes().some(
          (s) => s.args[2] === "set-option" && s.args.includes(BINDING_OPTION),
        ),
      () =>
        "expected restored binding; calls: " +
        JSON.stringify(
          programs
            .started()
            .filter((s) => s.bin === "tmux")
            .map((s) => s.args),
        ),
    );
    const [layout, rebind, forget] = writes();
    const mutations = [
      ["set-option", "-u", "-t", "$0", "status-format"],
      ["set-option", "-t", "$0", "status-format[0]", original],
      ["set-option", "-t", "$0", "status", "on"],
      ...[
        rowOption(0),
        rowOption(1),
        rowOption(2),
        rowOption(3),
        rowOption(4),
        PRIOR_OPTION,
        WROTE_OPTION,
      ].map((option) => ["set-option", "-q", "-u", "-t", "$0", option]),
    ];
    expect(layout!.args).toEqual([
      "-S",
      socket,
      ...mutations.flatMap((command, i) =>
        i === 0 ? command : [";", ...command],
      ),
    ]);
    expect(rebind!.args).toEqual(["-S", socket, "source-file", "-"]);
    expect(rebind!.stdin).toBe(originalBinding + "\n");
    expect(forget!.args.slice(2)).toEqual([
      "set-option",
      "-g",
      "-q",
      "-u",
      BINDING_OPTION,
    ]);
  } finally {
    await daemon.stop();
  }
});
