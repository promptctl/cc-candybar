import { OWNER_CONTEXT, whyFailed, type Launcher } from "../proc/launcher.js";
import { saysServerAbsent, spelled } from "../proc/tmux.js";
import { lineSplitter } from "../renderer-interface/wire.js";
import type { DaemonLogger } from "../utils/logger.js";

// [LAW:types-are-the-program] Why the host stopped hearing a server, by what
// can be done about it. `gone`: tmux said no server runs at the socket, so a
// request from it is evidence it is back. `failed`: tmux refused, could not
// be run, or ended the client, which only the person's tmux or environment
// can explain, so a bar shows it. `defect`: the host's own fault, such as a
// read of tmux it cannot parse, which its log holds and no bar shows.
export interface ObservationLoss {
  readonly kind: "gone" | "failed" | "defect";
  readonly reason: string;
}

export interface TmuxObservation {
  // Reads the format once, soon, for a change the caller expects before the
  // server's next expansion would report it. Reads asked for before that one
  // are the same read. The observation hears the change without it, later.
  readEarly(): void;
  close(): void;
}

export interface TmuxServerObserver {
  // Hears `format` as the server at `socket` expands it, each time it may
  // have changed, until the client ends or the observation closes. A closed
  // observation reports nothing more.
  observe(
    socket: string,
    format: string,
    events: {
      snapshot: (raw: string) => void;
      lost: (loss: ObservationLoss) => void;
    },
  ): TmuxObservation;
}

// [LAW:no-ambient-temporal-coupling] The delay is a guess at when Claude has
// printed an answer's rows. It is not measured in a live session. Nothing waits
// on it: a read that comes too soon finds the rows as they were, and the
// subscription reports the change.
const EARLY_READ_MS = 50;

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
// session's environment. [LAW:nothing-unseen] Each early read it runs or drops
// is traced through `log`.
export function productionTmuxServerObserver(
  launcher: Pick<Launcher, "launchChannel" | "clock">,
  log: DaemonLogger,
): TmuxServerObserver {
  return {
    observe(socket, format, events) {
      let open = true;
      const lost = (loss: ObservationLoss) => {
        if (open) events.lost(loss);
      };
      // tmux expands a subscription each second and sends it when it differs
      // from what it last sent, so a change in any session arrives within a
      // second. Added again under its name, it sends at its next tick.
      const subscribe =
        spelled([["refresh-client", "-B", `ccb::${format}`]]) + "\n";
      const expand = spelled([["display-message", "-p", format]]) + "\n";
      // [LAW:one-source-of-truth] A read hands over the server between two
      // ticks, and a change tmux announces to no control client can then
      // take it back to what the subscription last sent, which the
      // subscription never sends again. Added again with every read, the
      // subscription sends what the server then holds.
      const read = () => channel.write(expand + subscribe);
      let reply: string | undefined;
      let said = "";
      const stdout = lineSplitter((line) => {
        if (!open) return;
        const word = line.split(" ", 1)[0]!;
        if (word === "%subscription-changed")
          events.snapshot(line.slice(line.indexOf(" : ") + 3));
        else if (word === "%end" && reply !== undefined) events.snapshot(reply);
        else if (word === "%error")
          lost({ kind: "failed", reason: reply ?? line });
        else if (FOCUS.has(word)) read();
        reply = word.startsWith("%") ? undefined : line;
      });
      const channel = launcher.launchChannel({
        ...OWNER_CONTEXT,
        bin: "tmux",
        args: [
          ...["-S", socket, "-N", "-C", "attach-session", "-E"],
          // tmux 3.8's legacy control format omits floating panes.
          ...["-f", "ignore-size,no-output,no-detach-on-destroy,new-layouts"],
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
        // A channel's end carries no output, since all of it was heard, so
        // its end is judged with what it said.
        const ended = { ...(await channel.ended), stderr: said };
        lost({
          kind: saysServerAbsent(ended, socket) ? "gone" : "failed",
          reason:
            said.trim() ||
            (ended.ok ? "tmux control client ended" : whyFailed(ended)),
        });
      });
      // [LAW:no-ambient-temporal-coupling] The observation owns its one early
      // read: asked for while it waits, it is that read, and it goes with the
      // observation. The delay only brings a change sooner. A change later
      // than it is the subscription's to report.
      let early: (() => void) | undefined;
      // [LAW:nothing-unseen] The read is logged where the timer makes it, so a
      // read that ran is told from one that was dropped with its observation.
      const label = `visibility socket=${JSON.stringify(socket)} early read`;
      return {
        readEarly() {
          // [LAW:nothing-unseen] A read asked of a closed observation is dropped,
          // and the log says so, as close() does for a read it cancels.
          if (!open) {
            log("info", `${label} dropped with its observation`);
            return;
          }
          early ??= launcher.clock.after(
            "tmux early read " + socket,
            EARLY_READ_MS,
            () => {
              early = undefined;
              log("info", `${label} ran`);
              read();
            },
            { unref: true },
          );
        },
        close() {
          open = false;
          if (early) {
            early();
            early = undefined;
            log("info", `${label} dropped with its observation`);
          }
          channel.end();
        },
      };
    },
  };
}
