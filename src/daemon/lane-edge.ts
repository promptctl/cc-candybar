import { barPaneArgv } from "../bar-pane/args.js";
import { INSTANCE } from "./pane-subscription.js";
import { PANE_ID } from "../tmux-hint.js";
import { runTmuxAsync, tmuxExecutable, type Commands } from "../proc/tmux.js";
import type { Launcher } from "../proc/launcher.js";
import { shellWord } from "../shell-word.js";
import type { TmuxHint } from "../tmux-hint.js";
import { digestOf } from "../utils/plain.js";
import type { BarPaneEdge, BarPaneHost, ManagedPane } from "./lane-setup.js";

// The split records this invocation before reporting its new ID. All variable
// shell words are quoted once in EXEC. The gate runs on the drawing pane and
// completes before even a missing follower executable can trigger pane-died.
const GATE =
  '"$CC_CANDYBAR_TMUX" -S "$CC_CANDYBAR_PANE_SOCKET" set-option -pt "$TMUX_PANE" remain-on-exit off && exec /bin/sh -c "$CC_CANDYBAR_PANE_EXEC"';
const PRINTED_GATE = '/bin/sh -c "' + GATE.replace(/["$]/g, "\\$&") + '" ';
function owner(source: TmuxHint, host: BarPaneHost): string {
  return (
    "candybar-pane-" +
    digestOf([source.socket, source.pane, source.server, host.socket])
  );
}

export function productionBarPaneEdge(launcher: Launcher): BarPaneEdge {
  // [LAW:single-enforcer] Every call is made on the server the source's hint
  // names; the runner refuses one that finds another at the socket.
  const run = async (source: TmuxHint, commands: Commands) => {
    const result = await runTmuxAsync(launcher, source, "lane.tmux", commands);
    if (result.kind !== "ok") throw new Error(result.reason);
    return result.stdout;
  };
  return {
    async find(source, host) {
      const marker = owner(source, host);
      const text = await run(source, [
        [
          "list-panes",
          "-a",
          "-f",
          `#{m:*${marker} *,#{pane_start_command}}`,
          "-F",
          "#{pane_id} #{pane_pid} #{pane_start_command}",
        ],
      ]);
      const prefix = PRINTED_GATE + marker + " ";
      const found = new Map<string, ManagedPane>();
      const rows = text.trimEnd();
      for (const line of rows === "" ? [] : rows.split("\n")) {
        const [drawing, , ...rest] = line.split(" ");
        if (!drawing || !PANE_ID.test(drawing))
          throw new Error("tmux returned incomplete managed-pane metadata");
        const cmd = rest.join(" ");
        if (!cmd.startsWith(prefix)) continue;
        const instance = cmd.slice(prefix.length);
        if (INSTANCE.test(instance)) found.set(drawing, { drawing, instance });
      }
      if (found.size > 1)
        throw new Error("multiple managed bar panes claim this source");
      return [...found.values()][0] ?? null;
    },
    async open(source, host, instance) {
      if (!INSTANCE.test(instance))
        throw new Error("invalid bar pane instance");
      const binary = await tmuxExecutable(launcher, "lane.tmux");
      // The pane is told the server it is split on, which is the source's.
      const argv = [
        ...host.node,
        host.bundle,
        "bar-pane",
        ...barPaneArgv(source, instance),
      ];
      const drawing = (
        await run(source, [
          [
            "split-window",
            "-d",
            "-v",
            "-l",
            "1",
            "-t",
            source.pane,
            "-P",
            "-F",
            "#{pane_id}",
            "-e",
            "CC_CANDYBAR_SOCKET=" + host.socket,
            "-e",
            "CC_CANDYBAR_TMUX=" + binary,
            "-e",
            "CC_CANDYBAR_PANE_SOCKET=" + source.socket,
            "-e",
            "CC_CANDYBAR_PANE_EXEC=exec " + argv.map(shellWord).join(" "),
            "/bin/sh",
            "-c",
            GATE,
            owner(source, host),
            instance,
          ],
        ])
      ).trim();
      if (!PANE_ID.test(drawing) || drawing === source.pane)
        throw new Error("tmux split returned no distinct drawing pane ID");
      return { drawing, instance };
    },
    async retire(source, host, pane) {
      // [LAW:single-enforcer] Check the immutable command on the same tmux
      // queue as the kill, on the source's server (the runner's guard). A
      // reused socket cannot name our pane.
      if (!PANE_ID.test(pane.drawing))
        throw new Error("invalid drawing pane ID");
      if (!INSTANCE.test(pane.instance))
        throw new Error("unverified drawing pane identity");
      const expected = PRINTED_GATE + owner(source, host) + " " + pane.instance;
      const literal = expected
        .replaceAll("#", "##")
        .replaceAll(",", "#,")
        .replaceAll("}", "#}");
      const commandCheck = `#{==:#{pane_start_command},${literal}}`;
      // tmux quotes the comparison's literal expansion via an environment-free
      // format. The fixed gate contains no format delimiters or commas.
      const result = await run(source, [
        [
          "if-shell",
          "-F",
          "-t",
          pane.drawing,
          commandCheck,
          "kill-pane -t " + pane.drawing,
          "display-message -p retirement-mismatch",
        ],
      ]);
      if (result.trim())
        throw new Error("tmux drawing pane changed before retirement");
    },
  };
}
