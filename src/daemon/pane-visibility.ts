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

export interface TmuxServerView {
  readonly serverPid: number;
  readonly panes: ReadonlyMap<string, PaneFacts>;
}

// [LAW:parse-dont-validate] A missing row can authorize a physical pane's
// removal. Only a complete read from one incarnation can establish absence.
export function readServerView(raw: string): TmuxServerView {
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
  for (const row of rows) {
    const client = /^C (\$\d+) ([01])$/.exec(row);
    if (client) {
      if (client[2] === "1") controlled.add(client[1]!);
      continue;
    }
    const pane =
      /^P (%\d+) (\$\d+) (\d+) ([01]) ([01]) ([01]) ([01]) (?:(\d+) (\/[^\s]+)|-)$/u.exec(
        row,
      );
    if (
      !pane ||
      (pane[8] !== undefined && !Number.isSafeInteger(Number(pane[8])))
    )
      throw new Error("unrecognized tmux snapshot row");
    panes.push(pane);
  }
  const result = new Map<string, PaneFacts>();
  for (const row of panes) {
    const [, id, session, attached, current, zoomed, active, mouse, pid, tty] =
      row;
    const previous = result.get(id!);
    const running = pid === undefined ? null : { pid: Number(pid), tty: tty! };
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
  return { serverPid: Number(begin[1]), panes: result };
}

interface Observation {
  view: TmuxServerView | null;
  reason: string | null;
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
  constructor(
    private readonly observer: TmuxServerObserver,
    // [LAW:locality-or-seam] Visibility's readers take the view; a window
    // follower takes each read itself, because geometry the view leaves out
    // moves without changing it, and takes the loss that stops the reads.
    private readonly heard: {
      // The server's view differs from the last one published.
      readonly changed: (socket: string, view: TmuxServerView | null) => void;
      // The server was read again after an event, changed or not.
      readonly read: (socket: string) => void;
      // This observation of the server ended: no read follows until a new one.
      readonly lost: (socket: string, reason: string) => void;
    },
    private readonly log: DaemonLogger,
  ) {}

  shown(hint: TmuxHint | null | undefined): boolean {
    if (!hint) return true;
    const view = this.servers.get(hint.socket)?.view;
    return !view || view.panes.get(hint.pane)?.shown === true;
  }

  unavailable(socket: string): boolean {
    return this.servers.get(socket)?.reason != null;
  }

  reconcile(wanted: ReadonlySet<string>, retrySocket?: string): void {
    for (const [socket, observation] of this.servers) {
      if (wanted.has(socket)) continue;
      this.servers.delete(socket);
      observation.close?.();
      if (observation.view) this.heard.changed(socket, null);
    }
    for (const socket of wanted) {
      const held = this.servers.get(socket);
      if (!held || (socket === retrySocket && held.reason !== null))
        this.start(socket);
    }
  }

  private start(socket: string): void {
    const held: Observation = { view: null, reason: null, close: null };
    const prior = this.servers.get(socket);
    this.servers.set(socket, held);
    prior?.close?.();
    const lost = (reason: string) => {
      if (this.servers.get(socket) !== held || held.reason !== null) return;
      held.reason = reason;
      held.view = null;
      if (prior?.reason !== reason)
        this.log(
          "warn",
          `visibility socket=${JSON.stringify(socket)} unknown: ${reason}`,
        );
      const close = held.close;
      held.close = null;
      close?.();
      this.heard.changed(socket, null);
      this.heard.lost(socket, reason);
    };
    try {
      const close = this.observer.observe(socket, {
        lost,
        snapshot: (raw) => {
          if (this.servers.get(socket) !== held || held.reason !== null) return;
          let view: TmuxServerView;
          try {
            view = readServerView(raw);
          } catch (err) {
            lost(err instanceof Error ? err.message : String(err));
            return;
          }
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
          this.heard.read(socket);
        },
      });
      if (held.reason !== null || this.servers.get(socket) !== held) close();
      else held.close = close;
    } catch (err) {
      lost(err instanceof Error ? err.message : String(err));
    }
  }
}
