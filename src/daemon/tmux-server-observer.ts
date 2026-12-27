import { markedRows, type MarkedRows } from "../render/printed-statusline.js";
import { OWNER_CONTEXT, whyFailed, type Launcher } from "../proc/launcher.js";
import {
  saysServerAbsent,
  spelled,
  TMUX_BOUND,
  type Command,
} from "../proc/tmux.js";
import { SERVER_REPLACED, type TmuxHint } from "../tmux-hint.js";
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

// [LAW:no-ambient-temporal-coupling] The observation numbers its reads in the
// order it sends them, and tmux answers them in that order on one stream, so a
// snapshot heard after read n's reply was expanded after tmux handled read n.
// `through` on a snapshot is the last read whose reply has arrived.
export interface TmuxObservation {
  // Reads the format once, soon, for a change the caller expects before the
  // server's next expansion would report it. Reads asked for before that one
  // are the same read. The observation hears the change without it, later.
  // Returns the number of the first read sent from now: a snapshot whose
  // `through` reaches it was expanded after this asking.
  readEarly(): number;
  close(): void;
}

export interface PaneMarks {
  readonly pane: string;
  readonly server: number;
  readonly run: MarkedRows | null;
}

export interface TmuxServerObserver {
  // Hears `format` as the server at `socket` expands it, each time it may
  // have changed, until the client ends or the observation closes. A closed
  // observation reports nothing more.
  observe(
    socket: string,
    format: string,
    events: {
      snapshot: (raw: string, through: number, footer?: PaneMarks) => void;
      lost: (loss: ObservationLoss) => void;
    },
  ): TmuxObservation;
}

// [LAW:no-ambient-temporal-coupling] Counted from when Claude takes an answer
// of another height. In live sessions Claude had printed its rows by then, so
// the read finds them before the subscription's next tick. Nothing waits on
// it: a read that comes too soon finds the rows as they were, and the tick
// reports them.
const EARLY_READ_MS = 50;

// tmux tells a control client of a focus move in any session at once, and of
// most other changes only in the session it is attached to.
const FOCUS = new Set([
  "%session-window-changed",
  "%window-pane-changed",
  "%client-session-changed",
]);

export interface TmuxReads {
  follow(pane: TmuxHint | null): void;
  retain(socket: string): () => void;
  name(hint: TmuxHint): Promise<string>;
  managed(hint: TmuxHint, marker: string): Promise<string>;
}

type Events = Parameters<TmuxServerObserver["observe"]>[2];
interface Subscription {
  readonly events: Events;
  notice(raw: string): void;
  read(resubscribe?: boolean): void;
  // The reads sent, and the last one answered.
  sent: number;
  through: number;
}
interface Server {
  users: number;
  subscription?: Subscription;
  client?: ReturnType<typeof connect>;
}

type ClientLauncher = Pick<Launcher, "launchChannel" | "clock">;
type Reply = (rows: string[], error?: string) => void;

// [LAW:single-enforcer] tmux frames each command sent over stdin with
// %begin ... 1 and %end (or %error). Attach and hooks have flag 0. Every
// stdin command has one slot, including commands that print nothing, so a
// focus read can never satisfy a pending discovery or vice versa.
function connect(launcher: ClientLauncher, socket: string, server: Server) {
  const pending: Reply[] = [];
  const lifetime = new AbortController();
  let open = true;
  function stop(loss: ObservationLoss) {
    if (!open) return;
    open = false;
    delete server.client;
    channel.end();
    for (const answer of pending.splice(0)) answer([], loss.reason);
    server.subscription?.events.lost(loss);
  }
  let block: { id: string; client: boolean; rows: string[] } | undefined;
  const stdout = lineSplitter((line) => {
    if (!open) return;
    const word = line.split(" ", 1)[0]!;
    if (!block && word === "%begin") {
      block = { id: line.slice(6), client: line.endsWith(" 1"), rows: [] };
    } else if (block) {
      // A captured transcript can itself contain tmux control lines.
      if (line !== "%end" + block.id && line !== "%error" + block.id) {
        block.rows.push(line);
        return;
      }
      const { client, rows } = block;
      block = undefined;
      const error = word === "%error" ? rows.join("\n") || line : undefined;
      if (client) pending.shift()?.(rows, error);
      else if (error) stop({ kind: "failed", reason: error });
    } else if (word === "%subscription-changed") {
      server.subscription?.notice(line.slice(line.indexOf(" : ") + 3));
    } else if (FOCUS.has(word)) server.subscription?.read();
  });
  let said = "";
  // An attached client counts in session_attached and runs client-attached
  // hooks. Leave its environment, size and output alone. ':' chooses the
  // current session even when a less recent session is unattached.
  const channel = launcher.launchChannel({
    ...OWNER_CONTEXT,
    bin: "tmux",
    args: [
      "-S",
      socket,
      "-N",
      "-C",
      "attach-session",
      "-E",
      "-t",
      ":",
      // tmux 3.8's legacy control format omits floating panes.
      "-f",
      "ignore-size,no-output,no-detach-on-destroy,new-layouts",
    ],
    envOverlay: { TMUX: null, TMUX_PANE: null },
    category: "frames.visibility",
    signal: lifetime.signal,
    heard: { stdout: stdout.push, stderr: (text) => (said += text) },
  });
  launcher.clock.detach("tmux control client " + socket, async () => {
    const ended = { ...(await channel.ended), stderr: said };
    stop({
      kind: saysServerAbsent(ended, socket) ? "gone" : "failed",
      reason:
        said.trim() ||
        (ended.ok ? "tmux control client ended" : whyFailed(ended)),
    });
  });
  return {
    stop,
    send(text: string, ...answers: Reply[]) {
      pending.push(...answers);
      channel.write(text);
    },
    query(command: Command): Promise<string[]> {
      return new Promise((resolve, reject) => {
        // [LAW:no-ambient-temporal-coupling] A timed-out command may still
        // answer. Retire the stream with all its outstanding reads together.
        const cancel = launcher.clock.after(
          "tmux " + command[0],
          TMUX_BOUND,
          () => {
            // Closing stdin alone needs a responsive server to retire the client.
            lifetime.abort();
            stop({
              kind: "failed",
              reason: "tmux " + command[0] + " timed out",
            });
          },
          { unref: true },
        );
        pending.push((rows, error) => {
          cancel();
          if (error) reject(new Error(error));
          else resolve(rows);
        });
        channel.write(spelled([command]) + "\n");
      });
    },
  };
}

// [LAW:one-source-of-truth] One control client per referenced socket.
// Terminal-only sessions can ask for a name without asking tmux to expand
// visibility formats. The final consumer closes the client.
export function productionTmuxServerObserver(
  launcher: ClientLauncher,
  log: DaemonLogger,
): TmuxServerObserver & TmuxReads {
  const servers = new Map<string, Server>();
  let followed: TmuxHint | null = null;
  function retain(socket: string) {
    const server: Server = servers.get(socket) ?? { users: 0 };
    servers.set(socket, server);
    server.users++;
    return () => {
      if (--server.users === 0) {
        servers.delete(socket);
        server.client?.stop({
          kind: "gone",
          reason: "tmux control client released",
        });
      }
    };
  }
  function client(socket: string) {
    const server = servers.get(socket)!;
    return (server.client ??= connect(launcher, socket, server));
  }
  // Each reply identifies the server that actually answered, on the same
  // queue as the read. A temporary lease also covers a last discovery as a
  // surface retires.
  async function query(hint: TmuxHint, command: Command) {
    const release = retain(hint.socket);
    try {
      const rows = await client(hint.socket).query(command);
      const prefix = `Q ${hint.server} `;
      return rows.map((row) => {
        if (!row.startsWith(prefix)) throw new Error(SERVER_REPLACED);
        return row.slice(prefix.length);
      });
    } finally {
      release();
    }
  }
  return {
    retain,
    follow(pane) {
      const prior = followed;
      followed = pane;
      if (prior && prior.socket !== pane?.socket)
        servers.get(prior.socket)?.subscription?.read();
      if (pane) servers.get(pane.socket)?.subscription?.read();
    },
    async name(hint) {
      const [row] = await query(hint, [
        "display-message",
        "-p",
        "-t",
        hint.pane,
        "Q #{pid} #{pane_id} #S",
      ]);
      if (row === " ") return "";
      if (!row?.startsWith(hint.pane + " "))
        throw new Error("tmux did not report the requested pane");
      return row.slice(hint.pane.length + 1);
    },
    async managed(hint, marker) {
      // A replacement must report its pid even if it has no matching panes.
      const rows = await query(hint, [
        "list-panes",
        "-a",
        "-f",
        `#{||:#{!=:#{pid},${hint.server}},#{m:*${marker} *,#{pane_start_command}}}`,
        "-F",
        "Q #{pid} #{pane_id} #{pane_pid} #{pane_start_command}",
      ]);
      return rows.join("\n");
    },
    observe(socket, format, events) {
      const release = retain(socket);
      const server = servers.get(socket)!;
      const connection = client(socket);
      const target = () => (followed?.socket === socket ? followed : null);
      // [LAW:carrying-cost] Watch output only where the one panel follows.
      // Older tmux releases expose activity for the window as a whole.
      const subscribe = () => {
        const pane = target();
        // Match the leading % with ? to keep it out of tmux time expansion.
        const activity = pane
          ? `\tA #{S:#{W:#{P:#{?#{m:?${pane.pane.slice(1)},#{pane_id}},#{?pane_last_output_time,#{pane_last_output_time},#{window_activity}},}}}}`
          : "";
        return (
          spelled([["refresh-client", "-B", `ccb::${format}${activity}`]]) +
          "\n"
        );
      };
      let trailing: (() => void) | undefined;
      const expand = spelled([["display-message", "-p", format]]) + "\n";
      // A subscription is answered with nothing; its values come as notices.
      const subscribed: Reply = (_rows, error) => {
        if (server.subscription === subscription && error)
          connection.stop({ kind: "failed", reason: error });
      };
      // A change right after a focus read can restore the last subscription
      // value. Re-subscribe so tmux will send that value on its next tick.
      const subscription: Subscription = {
        events,
        sent: 0,
        through: 0,
        notice(raw) {
          if (!target()) {
            events.snapshot(raw.split("\tA ", 1)[0]!, subscription.through);
            return;
          }
          // [LAW:no-ambient-temporal-coupling] A second repaint in the
          // same timestamp second produces no notice. Read once past it.
          subscription.read(false);
          trailing?.();
          trailing = launcher.clock.after(
            "tmux footer " + socket,
            1000,
            () => {
              trailing = undefined;
              if (target()) subscription.read(false);
            },
            { unref: true },
          );
        },
        read: (resubscribe = true) => {
          const read = ++subscription.sent;
          const pane = target();
          let footer: PaneMarks | undefined;
          // [LAW:no-silent-failure] An expansion always names its server, so
          // an empty reply reaches the snapshot's reader as the defect it is.
          const expanded: Reply = (rows, error) => {
            if (server.subscription !== subscription) return;
            if (error)
              return connection.stop({ kind: "failed", reason: error });
            if (pane !== target()) return;
            subscription.through = read;
            events.snapshot(rows.join("\n"), read, footer);
          };
          // [LAW:no-ambient-temporal-coupling] Queue the capture and its
          // geometry together. Publish only once both replies have arrived.
          const commands = resubscribe ? expand + subscribe() : expand;
          const answers = resubscribe ? [expanded, subscribed] : [expanded];
          if (!pane) return connection.send(commands, ...answers);
          const capture = spelled([["capture-pane", "-p", "-t", pane.pane]]);
          const captured: Reply = (lines, error) => {
            if (error) log("warn", `tmux capture ${pane.pane}: ${error}`);
            footer = {
              pane: pane.pane,
              server: pane.server,
              run: error ? null : markedRows(lines),
            };
          };
          connection.send(capture + "\n" + commands, captured, ...answers);
        },
      };
      server.subscription = subscription;
      connection.send(subscribe(), subscribed);
      let early: (() => void) | undefined;
      const label = `visibility socket=${JSON.stringify(socket)} early read`;
      return {
        readEarly() {
          const next = subscription.sent + 1;
          if (server.subscription !== subscription) {
            log("info", `${label} dropped with its observation`);
            return next;
          }
          early ??= launcher.clock.after(
            "tmux early read " + socket,
            EARLY_READ_MS,
            () => {
              early = undefined;
              log("info", `${label} ran`);
              subscription.read();
            },
            { unref: true },
          );
          return next;
        },
        close() {
          if (server.subscription !== subscription) return;
          delete server.subscription;
          trailing?.();
          if (early) {
            early();
            log("info", `${label} dropped with its observation`);
          }
          release();
          server.client?.send(
            spelled([["refresh-client", "-B", "ccb"]]) + "\n",
            subscribed,
          );
        },
      };
    },
  };
}
