import {
  OWNER_CONTEXT,
  whyFailed,
  type Channel,
  type Launcher,
} from "../proc/launcher.js";
import { spelled } from "../proc/tmux.js";
import { lineSplitter } from "../renderer-interface/wire.js";

export interface TmuxServerObserver {
  // Hears `format` as the server at `socket` expands it, each time it may
  // have changed.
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
      // tmux expands a subscription each second and sends it when it differs
      // from what it last sent, so a change in any session arrives within a
      // second. Added again under its name, it sends at its next tick.
      const subscribe =
        spelled([["refresh-client", "-B", `ccb::${format}`]]) + "\n";
      const expand = spelled([["display-message", "-p", format]]) + "\n";
      const attach = (): Channel => {
        let reply: string | undefined;
        let said = "";
        let heard = false;
        const snapshot = (raw: string) => {
          heard = true;
          events.snapshot(raw);
        };
        const stdout = lineSplitter((line) => {
          const word = line.split(" ", 1)[0]!;
          if (word === "%subscription-changed")
            snapshot(line.slice(line.indexOf(" : ") + 3));
          else if (word === "%end" && reply !== undefined) snapshot(reply);
          else if (word === "%error") events.lost(reply ?? line);
          // [LAW:one-source-of-truth] A focus read hands over the server
          // between two ticks, and a change tmux announces to no control
          // client can then take it back to what the subscription last sent,
          // which the subscription never sends again. Added again with every
          // focus read, the subscription sends what the server then holds.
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
          category: "frames.visibility",
          heard: { stdout: stdout.push, stderr: (text) => (said += text) },
        });
        channel.write(subscribe);
        launcher.clock.detach("tmux control client " + socket, async () => {
          const result = await channel.ended;
          if (channel !== current) return;
          // A client that read the server and then ended cleanly was detached
          // or saw the server exit, and the user's `attach -d` or
          // `detach-client` detaches it too. Attaching again tells which: a
          // server that has gone refuses the client in its own words.
          if (result.ok && heard) current = attach();
          else
            events.lost(
              said.trim() ||
                (result.ok ? "tmux control client ended" : whyFailed(result)),
            );
        });
        return channel;
      };
      // The client while the observation is open; null once it is closed.
      let current: Channel | null = attach();
      return () => {
        current?.end();
        current = null;
      };
    },
  };
}
