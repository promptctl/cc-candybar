import type { MarkedRows } from "../render/printed-statusline.js";
import { readPanelView, type PanelView } from "../bar-window/layout.js";
import { compareStructural, observable, runInAction } from "mobx";
import type { Timekeeper } from "../time.js";
import { backedOffMs, type Every } from "../utils/period.js";
import { paneIn, parseServerPid, type TmuxHint } from "../tmux-hint.js";
import type {
  ObservationLoss,
  PaneMarks,
  TmuxObservation,
  TmuxServerObserver,
} from "./tmux-server-observer.js";
import type { DaemonLogger } from "../utils/logger.js";
import type { Asked } from "../utils/outcome.js";
import {
  CLIENT_LAYOUT,
  PANE_LAYOUT,
  WINDOW_LAYOUT,
  readPaneLayout,
  readWindowLayout,
  type LayoutCell,
  type PaneGeometry,
} from "../tmux-layout.js";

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

// [LAW:one-source-of-truth] A pane holds what it was opened for only while it
// runs a process: one kept after its process exited holds nothing.
export function runsProcess(
  view: TmuxServerView,
  hint: Pick<TmuxHint, "server" | "pane">,
): boolean {
  return Boolean(paneIn(view, hint)?.process);
}

// One complete read of a server.
export interface ServerRead {
  readonly kind: "read";
  readonly view: TmuxServerView;
  // [LAW:types-are-the-program] Where its panes are tiled, or why the read
  // could not say.
  readonly geometry: Asked<ServerGeometry>;
  readonly panels: Asked<PanelView>;
  // Only the fields that can move a panel or change strip sizing.
  readonly layout: string;
}

export interface TmuxServerView {
  readonly serverPid: number;
  readonly panes: ReadonlyMap<string, PaneFacts>;
}

// [LAW:one-source-of-truth] One read of the whole server, which the observer
// has tmux expand and readServer parses. Its rows are split by tabs, since a
// control-mode line holds no newline. Inside `#{L:}` the session and window
// are the reading client's, so each client's row is read in a session loop
// matched on its `client_session`, which keeps the loop's client.
export const SERVER_READ =
  `B #{pid}\t#{S:#{W:W ${WINDOW_LAYOUT}|#{?window_zoomed_flag,#{window_visible_layout},}\t#{P:P #{pane_id} #{session_id} #{window_active} #{window_zoomed_flag} #{pane_active} #{?mouse,1,0} #{?pane_pid,#{pane_pid},-} #{?pane_tty,#{pane_tty},-}\tL ` +
  PANE_LAYOUT +
  `\tR #{pane_id} #{pane_in_mode}\t}}}#{L:#{S:#{?#{==:#{session_name},#{client_session}},C #{session_id} #{?#{m:*no-output*,#{client_flags}},no-output,#{?client_control_mode,control,terminal}}\tK ${CLIENT_LAYOUT}|#{client_activity}\t,}}}E #{pid}`;

// [LAW:decomposition] Where each pane of a server is tiled, read from the
// rows window followers lay out from. Apart from the view, so a pane that
// only moves wakes what reads its place and nothing that reads visibility,
// and a layout the host cannot read, such as a form a newer tmux prints,
// leaves the view read all the same.
export interface ServerGeometry {
  readonly serverPid: number;
  // One place per pane, however many sessions its window is linked into.
  readonly panes: ReadonlyMap<string, TiledPane>;
}

// A pane's place, with the tiled layout of the window it stands in.
export type TiledPane = PaneGeometry & {
  readonly windowLayout: LayoutCell;
  readonly run: MarkedRows | null;
};

// The pane each client of a server would type into: the active pane of the
// window the client shows. Control clients show nothing.
export interface ClientPanes {
  readonly server: number;
  readonly clients: ReadonlyArray<{
    readonly pid: number;
    readonly tty: string;
    readonly pane: string;
  }>;
}

// [LAW:single-enforcer] The clients of the tmux server a pane is on, as its
// last read found them: none when that read is of another server on the
// socket, or there is no read, whose cause the server's own issue names.
export const clientsOfServer = (
  typing: ClientPanes | null,
  pane: { readonly server: number },
): ClientPanes["clients"] =>
  typing?.server === pane.server ? typing.clients : [];

export const clientPanesOf = (read: ServerRead): ClientPanes | null => {
  if (read.panels.kind !== "ok" || read.geometry.kind !== "ok") return null;
  const panes = [...read.geometry.value.panes];
  return {
    server: read.geometry.value.serverPid,
    clients: read.panels.value.clients.flatMap(({ layout }) => {
      const active = layout.control
        ? undefined
        : panes.find(([, p]) => p.window === layout.window && p.active);
      return active
        ? [{ pid: layout.pid, tty: layout.tty, pane: active[0] }]
        : [];
    }),
  };
};

// [LAW:parse-dont-validate] A missing row can authorize a physical pane's
// removal. Only a complete read from one incarnation can establish absence,
// and a read can never say its server is gone.
export function readServer(
  raw: string,
  footer?: PaneMarks,
): ServerRead | (ObservationLoss & { readonly kind: "failed" | "defect" }) {
  const defect = (reason: string) => ({ kind: "defect", reason }) as const;
  const rows = raw.split("\t");
  const begin = /^B (\S+)$/.exec(rows.shift() ?? "");
  const serverPid = parseServerPid(begin?.[1] ?? "");
  if (!begin || serverPid === null || rows.pop() !== `E ${begin[1]}`)
    return defect("incomplete tmux server snapshot");
  // Sessions a client views, and those a control client views, which shows
  // every window of its session at once.
  const viewed = new Set<string>();
  const controlled = new Set<string>();
  let clients = 0;
  const rowsOfPanes: RegExpExecArray[] = [];
  let marked: PaneMarks | undefined;
  const layout: string[] = [];
  const clientRows: string[] = [];
  for (const row of rows) {
    if (row.startsWith("K ")) {
      clientRows.push(row.slice(2));
      // Activity orders candidates on the next placement. Typing alone
      // should never move an already placed panel or wake every strip.
      layout.push(row.replace(/\|\d+$/, ""));
      continue;
    }
    if (row.startsWith("R ")) {
      const [, pane, mode] = row.split(" ");
      if (
        footer?.server === serverPid &&
        pane === footer.pane &&
        mode === "0" &&
        footer.run !== null
      )
        marked = footer;
      continue;
    }
    if (/^[LW] /.test(row)) {
      layout.push(row);
      continue;
    }
    const client = /^C (\$\d+) (terminal|control|no-output)$/.exec(row);
    if (client) {
      clients += 1;
      // A client tmux sends no pane output views nothing: the observer's own,
      // and any other reader like it.
      if (client[2] !== "no-output") viewed.add(client[1]!);
      if (client[2] === "control") controlled.add(client[1]!);
      continue;
    }
    const pane =
      /^P (%\d+) (\$\d+) ([01]) ([01]) ([01]) ([01]) (\d+|-) (\/\S+|-)$/u.exec(
        row,
      );
    // [LAW:types-are-the-program] A pane with no pid runs nothing, whatever
    // its tty: tmux keeps the tty of a pane whose process exited. A pid with
    // no tty is no state tmux reports, so it refuses the read.
    if (
      !pane ||
      (pane[7] !== "-" &&
        (pane[8] === "-" || !Number.isSafeInteger(Number(pane[7]))))
    )
      return defect("unrecognized tmux snapshot row");
    rowsOfPanes.push(pane);
  }
  // [LAW:no-silent-failure] The observer's own client is attached while tmux
  // expands the read, so a read that lists no client comes from a tmux whose
  // formats cannot loop over clients (before 3.4), and would say nobody views
  // anything.
  if (clients === 0)
    return {
      kind: "failed",
      reason: "tmux listed no clients: candybar needs tmux 3.4 or later",
    };
  // [LAW:types-are-the-program] A physical pane is the set of its window
  // memberships: linked windows each list it once.
  const memberships = new Map<string, [PaneFacts, ...PaneFacts[]]>();
  for (const row of rowsOfPanes) {
    const [, id, session, current, zoomed, active, mouse, pid, tty] = row;
    const membership: PaneFacts = {
      shown:
        viewed.has(session!) &&
        (current === "1" || controlled.has(session!)) &&
        (zoomed === "0" || active === "1"),
      zoomed: zoomed === "1",
      mouse: mouse === "1",
      process: pid === "-" ? null : { pid: Number(pid), tty: tty! },
    };
    const group = memberships.get(id!);
    if (group) group.push(membership);
    else memberships.set(id!, [membership]);
  }
  if (
    ![...memberships.values()].every(([first, ...rest]) =>
      rest.every((m) => samePane(m, first)),
    )
  )
    return defect("inconsistent tmux pane identity or zoom");
  const panes = new Map(
    [...memberships].map(([id, all]): [string, PaneFacts] => {
      const [first] = all;
      // The pane is shown when any membership is. Visible memberships decide
      // which gestures reach it, so a hidden one cannot mask a visible one.
      const shown = all.some((m) => m.shown);
      const mouse = all.filter((m) => m.shown === shown).every((m) => m.mouse);
      return [id, { ...first, shown, mouse }];
    }),
  );
  let geometry: Asked<ServerGeometry>;
  const visible = new Map<string, string>();
  try {
    geometry = {
      kind: "ok",
      value: readGeometry(serverPid, layout, visible, marked),
    };
  } catch (err) {
    geometry = {
      kind: "failed",
      reason: err instanceof Error ? err.message : String(err),
    };
  }
  // [LAW:decomposition] A bad client row must not discard the server's
  // pane ownership or the tiled geometry used for strip sizing.
  let panels: Asked<PanelView>;
  try {
    panels =
      geometry.kind === "failed"
        ? geometry
        : {
            kind: "ok",
            value: readPanelView(clientRows, visible, geometry.value.panes),
          };
  } catch (err) {
    panels = {
      kind: "failed",
      reason: err instanceof Error ? err.message : String(err),
    };
  }
  return {
    kind: "read",
    panels,
    view: { serverPid, panes },
    geometry,
    layout:
      layout.join("\n") +
      (marked
        ? `\nR ${marked.pane} ${marked.run?.bottom} ${marked.run?.count}`
        : ""),
  };
}

// [LAW:parse-dont-validate] Where each pane is tiled, read from the layout
// rows of one read of the server.
function readGeometry(
  serverPid: number,
  rows: readonly string[],
  visible: Map<string, string>,
  marked: PaneMarks | undefined,
): ServerGeometry {
  const places = new Map<string, PaneGeometry>();
  const windows = new Map<string, LayoutCell>();
  for (const row of rows) {
    // A row per session the pane's window is linked into, each placing the
    // pane alike; and so for a window's layout.
    if (row.startsWith("L ")) {
      const { session, ...place } = readPaneLayout(row.slice(2).split("|"));
      places.set(place.pane, place);
    }
    if (row.startsWith("W ")) {
      const fields = row.slice(2).split("|");
      const { window, root } = readWindowLayout(fields.slice(0, 2));
      visible.set(window, fields[2] || fields[1]!);
      windows.set(window, root);
    }
  }
  const panes = new Map<string, TiledPane>();
  for (const [pane, place] of places) {
    const windowLayout = windows.get(place.window);
    if (!windowLayout)
      throw new Error("tmux listed a pane in a window it gave no layout for");
    panes.set(pane, {
      ...place,
      windowLayout,
      run: marked?.pane === pane ? marked.run : null,
    });
  }
  return { serverPid, panes };
}

// One physical pane: the same process, or none, under the same zoom.
const samePane = (a: PaneFacts, b: PaneFacts): boolean =>
  a.zoomed === b.zoomed &&
  a.process?.pid === b.process?.pid &&
  a.process?.tty === b.process?.tty;

// [LAW:one-source-of-truth] Two reads of a server agree when every fact of
// every pane does, each pane compared whole and matched by id, whatever order
// tmux listed them in, so no fact a pane gains can move unpublished. A view
// not yet held agrees with none.
function sameView(a: TmuxServerView | null, b: TmuxServerView): boolean {
  return (
    a !== null &&
    a.serverPid === b.serverPid &&
    a.panes.size === b.panes.size &&
    [...b.panes].every(([id, pane]) => compareStructural(a.panes.get(id), pane))
  );
}

// A lost server is observed again after a delay that doubles with each loss
// in a row, so one that stays gone costs a tmux client a minute at most.
const RETRY: Every = { okMs: 0, failedMs: 5000 };
const RETRY_MAX_MS = 60_000;

// [LAW:types-are-the-program] Whether a bar says each kind of loss, total
// over the kinds, so a new kind decides here before any bar shows it.
// [LAW:single-enforcer] A bar shows what the person at it can act on; the
// host's defect in reading the server is its log's alone.
const BAR_SAYS: Readonly<Record<ObservationLoss["kind"], boolean>> = {
  gone: true,
  failed: true,
  defect: false,
};

// [LAW:no-ambient-temporal-coupling] A point in a server's reads, taken when a
// caller asks for one: the first read the observation then holding the server
// sends after the asking, or, with no client there to read, any read of an
// observation started after it. A read heard from a later observation was
// made after the asking too.
export type ReadTicket =
  | {
      readonly kind: "read";
      readonly generation: number;
      readonly read: number;
    }
  | { readonly kind: "next-observation"; readonly after: number };

// How far a server's reads have been heard: the observation, and the last
// read whose reply it has published.
interface HeardThrough {
  readonly generation: number;
  readonly read: number;
}

interface Observation {
  // Counts up across every observation the host starts, so a later one is
  // always greater.
  readonly generation: number;
  view: TmuxServerView | null;
  panels: Asked<PanelView> | null;
  // What window followers were last woken for on this server.
  layout: string | null;
  // The earliest outstanding ask. A later take on this server cannot
  // postpone placement when the earlier reply confirms the focused pane.
  // Placement always reads the latest take, including any later change.
  requested?: number;
  // Why the last layout read could not be read, if it could not.
  unreadable: string | null;
  // Observations of this server lost in a row, this one's included once lost.
  lostInRow: number;
  ended: boolean;
  // The observer's open client of the server, until it is lost or retired.
  client: TmuxObservation | null;
  // The next observation of a server this one lost.
  retry: { readonly due: number; readonly cancel: () => void } | null;
}

// [LAW:no-ambient-temporal-coupling] An entry represents one observer
// generation. Closing removes its authority before any external cleanup.
export class PaneVisibility {
  private readonly servers = new Map<string, Observation>();
  private started = 0;
  // [LAW:one-source-of-truth] How far each server's reads have been heard: the
  // observation, and the last read whose reply it has published. Set only
  // after the read's layout is published, so it never vouches for a placement
  // that has not been read yet. Observable, so what waits on a read follows it.
  private readonly heardThrough = observable.map<string, HeardThrough>(
    {},
    { deep: false },
  );
  // [LAW:one-source-of-truth] Where each observed server last read its panes
  // tiled. A loss leaves it standing, since the server's layout is then
  // unknown, not gone; it goes with its observation, or when a read finds a
  // layout the host cannot read. Observable, so a strip's split follows it.
  private readonly geometries = observable.map<string, ServerGeometry>(
    {},
    { deep: false },
  );
  // [LAW:one-source-of-truth] Why the host cannot hear each server it
  // observes, held from the observation's end until a read of the server
  // succeeds, so restarting an observation does not hide its loss.
  // Observable, so what derives from a loss follows it; each is replaced
  // whole, never changed in place.
  private readonly losses = observable.map<string, ObservationLoss>(
    {},
    { deep: false },
  );
  // [LAW:one-source-of-truth] The pane each client of a server types into, as
  // its last read found them, while the server is heard. Observable, so the
  // answer to where the keyboard is follows a pane switch.
  private readonly typing = observable.map<string, ClientPanes>(
    {},
    { deep: false },
  );
  constructor(
    private readonly observer: TmuxServerObserver,
    // [LAW:locality-or-seam] Visibility's readers take the view; what reads
    // where panes are tiled is woken apart, when that may have moved.
    private readonly heard: {
      // The server's view differs from the last one published.
      readonly changed: (socket: string, view: TmuxServerView | null) => void;
      // Where the server tiles its panes may differ from the last read: a
      // read found it changed, or the host can no longer read the server.
      readonly moved: (socket: string) => void;
    },
    private readonly log: DaemonLogger,
    private readonly clock: Pick<Timekeeper, "after" | "monotonic">,
  ) {}

  // Why the host cannot observe the server, as the bar of every session whose
  // lane needs the observation says it; "" while it can.
  issue(socket: string): string {
    const lost = this.losses.get(socket);
    return lost && BAR_SAYS[lost.kind]
      ? `The host cannot observe this tmux server: ${lost.reason}`
      : "";
  }

  // The panes of the server's last read, while it is heard.
  view(socket: string): TmuxServerView | null {
    return this.servers.get(socket)?.view ?? null;
  }

  // Native panels need a current observation even when physical strips
  // still need the last known tiled geometry during recovery.
  panels(socket: string): Asked<PanelView> | null {
    const held = this.servers.get(socket);
    return held?.view ? held.panels : null;
  }

  // The pane each client of the server types into, while it is heard.
  clientPanes(socket: string): ClientPanes | null {
    return this.typing.get(socket) ?? null;
  }

  // Where the server's last read tiled its panes, heard or not.
  geometry(socket: string): ServerGeometry | null {
    return this.geometries.get(socket) ?? null;
  }

  // [LAW:single-enforcer] The host's one observer of a server makes every
  // read of it, an early one included. A server it does not hear has none.
  // [LAW:nothing-unseen] Each asking is logged here: what asked for it (`why`),
  // and whether a client was there to make it. The read the observer makes for
  // it is logged where its timer fires.
  // Returns the ticket a later read must reach. With no client to read, only
  // the server's next observation can.
  readEarly(socket: string, why: string): ReadTicket {
    const held = this.servers.get(socket);
    // Every observation started from now on is numbered past `started`.
    const ticket: ReadTicket = held?.client
      ? {
          kind: "read",
          generation: held.generation,
          read: held.client.readEarly(),
        }
      : { kind: "next-observation", after: this.started };
    if (held && ticket.kind === "read") held.requested ??= ticket.read;
    this.log(
      "info",
      `visibility socket=${JSON.stringify(socket)} early read ${ticket.kind === "read" ? `asked read=${ticket.read}` : "unheard"} ${why}`,
    );
    return ticket;
  }

  // Whether the server has been heard from a read made after `ticket`.
  heardSince(socket: string, ticket: ReadTicket): boolean {
    const heard = this.heardThrough.get(socket);
    if (heard === undefined) return false;
    return ticket.kind === "next-observation"
      ? heard.generation > ticket.after
      : heard.generation > ticket.generation ||
          (heard.generation === ticket.generation && heard.read >= ticket.read);
  }

  shown(hint: TmuxHint | null): boolean {
    if (!hint) return true;
    const view = this.servers.get(hint.socket)?.view;
    return !view || paneIn(view, hint)?.shown === true;
  }

  unavailable(socket: string): boolean {
    return this.servers.get(socket)?.ended === true;
  }

  // `live` is a server a statusline request just came from.
  reconcile(wanted: ReadonlySet<string>, live?: string): void {
    for (const [socket, observation] of this.servers) {
      if (wanted.has(socket)) continue;
      this.servers.delete(socket);
      runInAction(() => {
        this.losses.delete(socket);
        this.geometries.delete(socket);
        this.heardThrough.delete(socket);
        this.typing.delete(socket);
      });
      observation.retry?.cancel();
      observation.client?.close();
      if (observation.view) this.heard.changed(socket, null);
    }
    for (const socket of wanted) {
      const held = this.servers.get(socket);
      if (!held) this.start(socket);
      // [LAW:single-enforcer] A request from a server lost as gone is evidence
      // it is back, so its retry, backed off while nothing spoke from it,
      // comes due after the first delay instead. Never sooner: requests at
      // any rate observe it again once a delay at most. A server that spoke
      // and refused the read gains nothing from a request.
      else if (
        socket === live &&
        held.retry &&
        this.losses.get(socket)?.kind === "gone" &&
        held.retry.due - this.clock.monotonic() > RETRY.failedMs
      ) {
        held.lostInRow = 0;
        this.retryAfter(socket, held, RETRY.failedMs);
      }
    }
  }

  // [LAW:single-enforcer] The observation owns its recovery: a server it lost
  // is observed again while it is wanted, so a follower there is not left deaf
  // until a statusline request happens to name the server. Dropping or
  // replacing the observation cancels this.
  private retryAfter(socket: string, held: Observation, ms: number): void {
    held.retry?.cancel();
    held.retry = {
      due: this.clock.monotonic() + ms,
      cancel: this.clock.after(
        `tmux observation retry ${socket}`,
        ms,
        () => this.start(socket),
        { unref: true },
      ),
    };
  }

  private start(socket: string): void {
    const prior = this.servers.get(socket);
    const held: Observation = {
      generation: ++this.started,
      view: null,
      panels: null,
      // Always place panels again on recovery, even with identical rows.
      layout: null,
      unreadable: null,
      lostInRow: prior?.ended ? prior.lostInRow : 0,
      ended: false,
      client: null,
      retry: null,
    };
    this.servers.set(socket, held);
    prior?.retry?.cancel();
    prior?.client?.close();
    // Only the observation the host holds, while it lasts, speaks for the server.
    const current = () => this.servers.get(socket) === held && !held.ended;
    const lost = (loss: ObservationLoss) => {
      if (!current()) return;
      held.ended = true;
      held.view = null;
      held.lostInRow += 1;
      const fresh = !this.losses.has(socket);
      this.log(
        "warn",
        `visibility socket=${JSON.stringify(socket)} lost=${held.lostInRow} ${loss.kind}: ${loss.reason}`,
      );
      runInAction(() => {
        this.losses.set(socket, loss);
        this.typing.delete(socket);
      });
      const client = held.client;
      held.client = null;
      client?.close();
      this.heard.changed(socket, null);
      // Hide native panels on the first loss. A failed restart continues it.
      if (fresh) this.heard.moved(socket);
      this.retryAfter(
        socket,
        held,
        backedOffMs(RETRY, held.lostInRow, RETRY_MAX_MS),
      );
    };
    try {
      const client = this.observer.observe(socket, SERVER_READ, {
        lost,
        snapshot: (raw, through, footer) => {
          if (!current()) return;
          const read = readServer(raw, footer);
          if (read.kind !== "read") return lost(read);
          runInAction(() => this.losses.delete(socket));
          held.lostInRow = 0;
          // [LAW:no-ambient-temporal-coupling] One change of the rows the
          // geometry is read from publishes it before the view is heard, so a
          // reader of both reads them from one read.
          const moved =
            held.layout !== read.layout ||
            held.view?.serverPid !== read.view.serverPid ||
            held.panels?.kind !== read.panels.kind;
          held.panels = read.panels;
          // [LAW:no-ambient-temporal-coupling] One read publishes in one
          // action: its geometry, the placements it moves and how far the
          // server's reads have been heard, so an answer that reads them
          // changes once, from the whole read.
          runInAction(() => {
            if (moved) {
              held.layout = read.layout;
              const { geometry } = read;
              // [LAW:no-silent-failure] A layout the host cannot read is its
              // own defect, logged once a reason: where panes are tiled is
              // unknown until a layout it can read, never the one before it.
              const unreadable =
                geometry.kind === "failed" ? geometry.reason : null;
              if (unreadable !== null && unreadable !== held.unreadable)
                this.log(
                  "warn",
                  `geometry socket=${JSON.stringify(socket)} unknown: ${unreadable}`,
                );
              held.unreadable = unreadable;
              if (geometry.kind === "ok")
                this.geometries.set(socket, geometry.value);
              else this.geometries.delete(socket);
            }
            const typing = clientPanesOf(read);
            if (!typing) this.typing.delete(socket);
            else if (!compareStructural(this.typing.get(socket), typing))
              this.typing.set(socket, typing);
            const { view } = read;
            if (!sameView(held.view, view)) {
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
            const heard = this.heardThrough.get(socket);
            // [LAW:no-ambient-temporal-coupling] An adjacent echo can keep
            // the marked run fixed while a new take changes the footer's
            // height. Place that take before this read confirms it.
            const served =
              held.requested !== undefined && through >= held.requested;
            if (served) delete held.requested;
            if (moved || (served && footer)) this.heard.moved(socket);
            if (heard?.generation !== held.generation || heard.read !== through)
              this.heardThrough.set(socket, {
                generation: held.generation,
                read: through,
              });
          });
        },
      });
      if (current()) held.client = client;
      else client.close();
    } catch (err) {
      // [LAW:no-silent-failure] An observer reports through its events, so
      // one that throws is the host's own defect: logged, and observed again.
      lost({
        kind: "defect",
        reason: err instanceof Error ? err.message : String(err),
      });
    }
  }
}
