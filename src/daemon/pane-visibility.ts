import { observable, runInAction } from "mobx";
import type { TmuxHint } from "../tmux-hint.js";
import type { TmuxServerObserver } from "./tmux-server-observer.js";
import type { DaemonLogger } from "../utils/logger.js";

// The process a pane runs, as tmux reports it.
export interface PaneProcess {
  readonly pid: number;
  readonly tty: string;
}

export interface PaneFacts {
  readonly shown: boolean;
  readonly zoomed: boolean;
  readonly mouse: boolean;
  // [LAW:types-are-the-program] A pane can run no process and still be a
  // pane: an empty split, or one kept after its process exited.
  readonly process: PaneProcess | null;
}

// One complete read of a server.
export interface ServerRead {
  readonly view: TmuxServerView;
  // What the window followers on this server lay out from, kept opaque: the
  // host compares it between reads and never reads into it.
  readonly layout: string;
}

export interface TmuxServerView {
  readonly serverPid: number;
  readonly panes: ReadonlyMap<string, PaneFacts>;
}

// [LAW:parse-dont-validate] A missing row can authorize a physical pane's
// removal. Only a complete read from one incarnation can establish absence.
export function readServer(raw: string): ServerRead {
  const rows = raw.trimEnd().split("\n");
  const begin = /^B ([1-9]\d*)$/.exec(rows.shift() ?? "");
  if (
    !begin ||
    rows.pop() !== `E ${begin[1]}` ||
    !Number.isSafeInteger(Number(begin[1]))
  )
    throw new Error("incomplete tmux server snapshot");
  const controlled = new Set<string>();
  const panes: RegExpExecArray[] = [];
  const layout: string[] = [];
  for (const row of rows) {
    if (/^[LK] /.test(row)) {
      layout.push(row);
      continue;
    }
    const client = /^C (\$\d+) ([01])$/.exec(row);
    if (client) {
      if (client[2] === "1") controlled.add(client[1]!);
      continue;
    }
    const pane =
      /^P (%\d+) (\$\d+) (\d+) ([01]) ([01]) ([01]) ([01]) (\d+|-) (\/\S+|-)$/u.exec(
        row,
      );
    // [LAW:types-are-the-program] A pane with no pid runs nothing, whatever
    // its tty: tmux keeps the tty of a pane whose process exited. A pid with
    // no tty is no state tmux reports, so it refuses the read.
    if (
      !pane ||
      (pane[8] !== "-" &&
        (pane[9] === "-" || !Number.isSafeInteger(Number(pane[8]))))
    )
      throw new Error("unrecognized tmux snapshot row");
    panes.push(pane);
  }
  const result = new Map<string, PaneFacts>();
  for (const row of panes) {
    const [, id, session, attached, current, zoomed, active, mouse, pid, tty] =
      row;
    const previous = result.get(id!);
    const running = pid === "-" ? null : { pid: Number(pid), tty: tty! };
    const shown =
      Number(attached) > 0 &&
      (current === "1" || controlled.has(session!)) &&
      (zoomed === "0" || active === "1");
    if (
      previous &&
      (previous.process?.pid !== running?.pid ||
        previous.process?.tty !== running?.tty ||
        previous.zoomed !== (zoomed === "1"))
    )
      throw new Error("inconsistent tmux pane identity or zoom");
    // Linked windows share a physical pane. Visible memberships determine
    // which gestures can reach it. Hidden memberships cannot mask a visible one.
    const mouseEnabled =
      previous && previous.shown === shown
        ? previous.mouse && mouse === "1"
        : previous?.shown
          ? previous.mouse
          : mouse === "1";
    result.set(id!, {
      shown: shown || previous?.shown === true,
      zoomed: zoomed === "1",
      mouse: mouseEnabled,
      process: running,
    });
  }
  return {
    view: { serverPid: Number(begin[1]), panes: result },
    layout: layout.join("\n"),
  };
}

interface Observation {
  view: TmuxServerView | null;
  // What window followers lay out from at this observation's last read.
  layout: string | null;
  ended: boolean;
  close: (() => void) | null;
}

function sameServerView(a: TmuxServerView | null, b: TmuxServerView): boolean {
  if (!a || a.serverPid !== b.serverPid || a.panes.size !== b.panes.size)
    return false;
  for (const [id, next] of b.panes) {
    const pane = a.panes.get(id);
    if (
      !pane ||
      pane.shown !== next.shown ||
      pane.zoomed !== next.zoomed ||
      pane.mouse !== next.mouse ||
      pane.process?.pid !== next.process?.pid ||
      pane.process?.tty !== next.process?.tty
    )
      return false;
  }
  return true;
}

// [LAW:no-ambient-temporal-coupling] An entry represents one observer
// generation. Closing removes its authority before any external cleanup.
export class PaneVisibility {
  private readonly servers = new Map<string, Observation>();
  // [LAW:one-source-of-truth] Why the host cannot hear each server it
  // observes, held from the observation's end until a read of the server
  // succeeds, so restarting an observation does not hide its loss.
  // Observable, so what derives from a loss follows it.
  private readonly losses = observable.map<string, string>();
  constructor(
    private readonly observer: TmuxServerObserver,
    // [LAW:locality-or-seam] Visibility's readers take the view; a window
    // follower lays out from facts the view leaves out, and reads them itself
    // when they may have moved.
    private readonly heard: {
      // The server's view differs from the last one published.
      readonly changed: (socket: string, view: TmuxServerView | null) => void;
      // What a window follower lays out from may differ from its last read:
      // a read found it changed, or the host can no longer read the server.
      readonly moved: (socket: string) => void;
    },
    private readonly log: DaemonLogger,
  ) {}

  loss(socket: string): string | undefined {
    return this.losses.get(socket);
  }

  shown(hint: TmuxHint | null | undefined): boolean {
    if (!hint) return true;
    const view = this.servers.get(hint.socket)?.view;
    return !view || view.panes.get(hint.pane)?.shown === true;
  }

  unavailable(socket: string): boolean {
    return this.servers.get(socket)?.ended === true;
  }

  reconcile(wanted: ReadonlySet<string>, retrySocket?: string): void {
    for (const [socket, observation] of this.servers) {
      if (wanted.has(socket)) continue;
      this.servers.delete(socket);
      runInAction(() => this.losses.delete(socket));
      observation.close?.();
      if (observation.view) this.heard.changed(socket, null);
    }
    for (const socket of wanted) {
      const held = this.servers.get(socket);
      if (!held || (socket === retrySocket && held.ended)) this.start(socket);
    }
  }

  private start(socket: string): void {
    const held: Observation = {
      view: null,
      layout: null,
      ended: false,
      close: null,
    };
    const prior = this.servers.get(socket);
    this.servers.set(socket, held);
    prior?.close?.();
    const lost = (reason: string) => {
      if (this.servers.get(socket) !== held || held.ended) return;
      held.ended = true;
      held.view = null;
      if (this.losses.get(socket) !== reason)
        this.log(
          "warn",
          `visibility socket=${JSON.stringify(socket)} unknown: ${reason}`,
        );
      runInAction(() => this.losses.set(socket, reason));
      const close = held.close;
      held.close = null;
      close?.();
      this.heard.changed(socket, null);
      this.heard.moved(socket);
    };
    try {
      const close = this.observer.observe(socket, {
        lost,
        snapshot: (raw) => {
          if (this.servers.get(socket) !== held || held.ended) return;
          let read: ServerRead;
          try {
            read = readServer(raw);
          } catch (err) {
            lost(err instanceof Error ? err.message : String(err));
            return;
          }
          runInAction(() => this.losses.delete(socket));
          const { view } = read;
          if (!sameServerView(held.view, view)) {
            held.view = view;
            this.log(
              "info",
              `visibility socket=${JSON.stringify(socket)} server=${view.serverPid} shown=${
                [...view.panes]
                  .filter(([, p]) => p.shown)
                  .map(([id]) => id)
                  .join(",") || "-"
              }`,
            );
            this.heard.changed(socket, view);
          }
          if (held.layout !== read.layout) {
            held.layout = read.layout;
            this.heard.moved(socket);
          }
        },
      });
      if (held.ended || this.servers.get(socket) !== held) close();
      else held.close = close;
    } catch (err) {
      lost(err instanceof Error ? err.message : String(err));
    }
  }
}
