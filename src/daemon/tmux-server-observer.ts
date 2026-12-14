import { OWNER_CONTEXT, whyFailed, type Launcher } from "../proc/launcher.js";
import { lineSplitter } from "../renderer-interface/wire.js";
import { CLIENT_LAYOUT, PANE_LAYOUT } from "../bar-window/layout-facts.js";

export interface TmuxServerObserver {
  observe(
    socket: string,
    events: {
      snapshot: (raw: string) => void;
      lost: (reason: string) => void;
    },
  ): () => void;
}

// One read of the whole server (readServer in pane-visibility.ts), its rows
// split by tabs since a control-mode line holds no newline. The reading
// client's own row is `S`. Inside `#{L:}` the session and window are the
// reader's, so each client's row is read in a session loop matched on its
// `client_session`, which keeps the loop's client.
const serverRead = (self: number | null) =>
  "B #{pid}\t#{S:#{W:#{P:P #{pane_id} #{session_id} #{session_attached} #{window_active} #{window_zoomed_flag} #{pane_active} #{?mouse,1,0} #{?pane_pid,#{pane_pid},-} #{?pane_tty,#{pane_tty},-}\tL " +
  PANE_LAYOUT +
  `\t}}}#{L:#{S:#{?#{==:#{session_name},#{client_session}},#{?#{==:#{client_pid},${self}},S #{session_id},C #{session_id} #{client_control_mode}\tK ${CLIENT_LAYOUT}}\t,}}}E #{pid}`;

// tmux tells a control client of a focus move in any session at once, and of
// most other changes only in the session it is attached to.
const FOCUS = new Set([
  "%session-window-changed",
  "%window-pane-changed",
  "%client-session-changed",
]);

// [LAW:effects-at-boundaries] One control-mode client per server writes
// nothing into it and ends with the daemon. It is still an attached client:
// it counts in its session's `session_attached` and runs `client-attached`
// hooks. `ignore-size` keeps it out of window sizes, `no-output` from pane
// bytes, and `-E` from the session's environment.
export function productionTmuxServerObserver(
  launcher: Pick<Launcher, "launchChannel" | "clock">,
): TmuxServerObserver {
  return {
    observe(socket, events) {
      let reply: string | undefined;
      let said = "";
      const stdout = lineSplitter((line) => {
        const word = line.split(" ", 1)[0]!;
        // tmux expands a subscription each second and sends it when it
        // changed, so a change in any session arrives within a second.
        if (word === "%subscription-changed")
          events.snapshot(line.slice(line.indexOf(" : ") + 3));
        else if (word === "%end" && reply !== undefined) events.snapshot(reply);
        else if (word === "%error") events.lost(reply ?? line);
        else if (FOCUS.has(word))
          channel.write(`display-message -p '${read}'\n`);
        reply = word.startsWith("%") ? undefined : line;
      });
      const channel = launcher.launchChannel({
        ...OWNER_CONTEXT,
        bin: "tmux",
        args: [
          ...["-S", socket, "-N", "-C", "attach-session", "-E"],
          ...["-f", "ignore-size,no-output,no-detach-on-destroy"],
        ],
        category: "frames.visibility",
        heard: { stdout: stdout.push, stderr: (text) => (said += text) },
      });
      // A client that never spawned reads nothing, and its end says why.
      const read = serverRead(channel.pid);
      channel.write(`refresh-client -B 'ccb::${read}'\n`);
      launcher.clock.detach("tmux control client " + socket, async () => {
        const result = await channel.ended;
        events.lost(
          said.trim() ||
            (result.ok ? "tmux control client ended" : whyFailed(result)),
        );
      });
      return () => channel.end();
    },
  };
}
