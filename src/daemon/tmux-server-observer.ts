import { OWNER_CONTEXT, whyFailed, type Launcher } from "../proc/launcher.js";
import { spelled } from "../proc/tmux.js";
import { lineSplitter } from "../renderer-interface/wire.js";

export interface TmuxServerObserver {
  // Hears `format` as the server at `socket` expands it, each time it may
  // have changed, until the client ends or the returned close. A closed
  // observation reports nothing more.
  observe(
    socket: string,
    format: string,
    events: {
      snapshot: (raw: string) => void;
      lost: (reason: string) => void;
    },
  ): () => void;
}

// tmux tells a control client of a focus move in any session at once, and of
// most other changes only in the session it is attached to.
const FOCUS = new Set([
  "%session-window-changed",
  "%window-pane-changed",
  "%client-session-changed",
]);

// [LAW:effects-at-boundaries] The daemon's edge to a tmux server: one
// control-mode client per server, which writes nothing into it and ends with
// the daemon. It is still an attached client: it counts in its session's
// `session_attached` and runs `client-attached` hooks. `ignore-size` keeps it
// out of window sizes, `no-output` from pane bytes, and `-E` from the
// session's environment.
export function productionTmuxServerObserver(
  launcher: Pick<Launcher, "launchChannel" | "clock">,
): TmuxServerObserver {
  return {
    observe(socket, format, events) {
      let open = true;
      const lost = (reason: string) => {
        if (open) events.lost(reason);
      };
      // tmux expands a subscription each second and sends it when it differs
      // from what it last sent, so a change in any session arrives within a
      // second. Added again under its name, it sends at its next tick.
      const subscribe =
        spelled([["refresh-client", "-B", `ccb::${format}`]]) + "\n";
      const expand = spelled([["display-message", "-p", format]]) + "\n";
      let reply: string | undefined;
      let said = "";
      const stdout = lineSplitter((line) => {
        if (!open) return;
        const word = line.split(" ", 1)[0]!;
        if (word === "%subscription-changed")
          events.snapshot(line.slice(line.indexOf(" : ") + 3));
        else if (word === "%end" && reply !== undefined) events.snapshot(reply);
        else if (word === "%error") lost(reply ?? line);
        // [LAW:one-source-of-truth] A focus read hands over the server
        // between two ticks, and a change tmux announces to no control client
        // can then take it back to what the subscription last sent, which the
        // subscription never sends again. Added again with every focus read,
        // the subscription sends what the server then holds.
        else if (FOCUS.has(word)) channel.write(expand + subscribe);
        reply = word.startsWith("%") ? undefined : line;
      });
      const channel = launcher.launchChannel({
        ...OWNER_CONTEXT,
        bin: "tmux",
        args: [
          ...["-S", socket, "-N", "-C", "attach-session", "-E"],
          ...["-f", "ignore-size,no-output,no-detach-on-destroy"],
        ],
        // The daemon's environment is the shell's that spawned it, often one
        // in a tmux pane. tmux refuses as nested a client whose `$TMUX` is
        // set when its tty is a pane's, and a client on pipes has no tty, as
        // an empty pane has none.
        envOverlay: { TMUX: null },
        category: "frames.visibility",
        heard: { stdout: stdout.push, stderr: (text) => (said += text) },
      });
      channel.write(subscribe);
      launcher.clock.detach("tmux control client " + socket, async () => {
        const result = await channel.ended;
        lost(
          said.trim() ||
            (result.ok ? "tmux control client ended" : whyFailed(result)),
        );
      });
      return () => {
        open = false;
        channel.end();
      };
    },
  };
}
