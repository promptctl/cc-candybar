import { isPlainObject } from "../config/loader/validate-core.js";
import {
  reservationCommand,
  reservationPredicate,
  type Reservation,
} from "./reservation.js";
import {
  CLIENT_FIELDS,
  PANE_FIELDS,
  count,
  flag,
  formatOf,
  readRows,
  text,
  type RowOf,
} from "./layout-facts.js";
import type { Launcher } from "../proc/launcher.js";
import { runTmuxAsync, type Commands } from "../proc/tmux.js";
import type { PanelLayout } from "./panel-protocol.js";
import { clientKey, type Client, type Availability } from "./availability.js";

import type { TmuxHint } from "../tmux-hint.js";

// The pane Claude runs in, on the server the host started this follower for.
export type TmuxTarget = Pick<TmuxHint, "socket" | "server" | "pane">;
interface LayoutResult {
  clients: Client[];
  selected?: Client;
  layout: PanelLayout;
  issue?: string;
  closed?: boolean;
}

class InsetHeightError extends Error {}

class ServerEnded extends Error {}

// The follower's reservation goes with it, so a closed source leaves nothing
// to remove here.
const CLOSED = "Claude's tmux pane closed";
const closed: LayoutResult = {
  clients: [],
  layout: { kind: "layout", placement: "hidden" },
  closed: true,
  issue: CLOSED,
};

// The split embeds its unique owner in the pane's immutable start command.
// A title set later could race the first read or change during a user's
// session. Only the source pane's row spells the window's `layout`.
const paneFields = (mine: string, source: string) => ({
  ...PANE_FIELDS,
  mine: flag(mine),
  layout: text(`#{?#{==:#{pane_id},${source}},#{window_layout},}`),
});
type Pane = RowOf<ReturnType<typeof paneFields>>;
// What identifies where a pane sits, so a refused split is known again by it.
const placeOf = ({ id, session, window, left, top, width, height }: Pane) => [
  id,
  session,
  window,
  left,
  top,
  width,
  height,
];

// tmux's layout leaves give the allocated tile, including a modal scrollbar.
// A 3.8 session reports a versioned JSON tree. Older servers and legacy
// control clients use the checksummed compact geometry.
interface Tile {
  pane: string;
  left: number;
  top: number;
  width: number;
  height: number;
}

function integer(value: unknown): value is number {
  return typeof value === "number" && Number.isSafeInteger(value);
}

function jsonTiles(node: unknown): Tile[] {
  if (isPlainObject(node)) {
    if (Array.isArray(node.c)) return node.c.flatMap(jsonTiles);
    if (
      node.t === "p" &&
      typeof node.I === "string" &&
      /^%\d+$/.test(node.I) &&
      integer(node.x) &&
      integer(node.y) &&
      integer(node.w) &&
      integer(node.h)
    )
      return [
        {
          pane: node.I,
          left: node.x,
          top: node.y,
          width: node.w,
          height: node.h,
        },
      ];
  }
  throw new Error("tmux returned an invalid layout tile");
}

function layoutTiles(layout: string): Tile[] {
  if (layout.startsWith("{")) {
    const root: unknown = JSON.parse(layout);
    if (!isPlainObject(root) || root.V !== 2)
      throw new Error("tmux returned an unknown window layout version");
    return jsonTiles(root.L);
  }
  return Array.from(
    layout.matchAll(/(?:^|[,[{])(\d+)x(\d+),(\d+),(\d+),(\d+)(?=[,\]}]|$)/g),
    ([, width, height, left, top, id]) => ({
      pane: "%" + id,
      width: Number(width),
      height: Number(height),
      left: Number(left),
      top: Number(top),
    }),
  );
}

function tilesBelow(tiles: Tile[], pane: string): Set<string> {
  const source = tiles.find((tile) => tile.pane === pane);
  if (!source) throw new Error("tmux layout is missing the source pane");
  const below = source.top + source.height + 1;
  return new Set(
    tiles
      .filter(
        (tile) =>
          tile.width === source.width &&
          tile.left === source.left &&
          tile.top === below,
      )
      .map((tile) => tile.pane),
  );
}
// A client's activity only orders clients. It moves on every keystroke, which
// tmux reports no event for, so nothing wakes a follower when it alone moves.
const CLIENT_ROW = {
  ...CLIENT_FIELDS,
  activity: count("#{client_activity}"),
};

export class WindowLayout {
  private readonly predicate: string;
  private readonly paneRow: ReturnType<typeof paneFields>;
  constructor(
    private readonly launcher: Pick<Launcher, "launch">,
    readonly target: TmuxTarget,
    private readonly reservation: Reservation,
    // The tmux this follower runs, which the reservation pane calls back.
    private readonly executable: string,
  ) {
    this.predicate = reservationPredicate(reservation.title);
    this.paneRow = paneFields(this.predicate, target.pane);
  }

  // [LAW:single-enforcer] Every read and change is made on the server the
  // target names, so a server replaced at the socket is one that ended: the
  // runner's `gone` covers it, whether or not the host observes it.
  private async tmux(...commands: Commands): Promise<string> {
    const result = await runTmuxAsync(
      this.launcher,
      this.target,
      "bar-window.tmux",
      commands,
    );
    if (result.kind === "gone")
      throw new ServerEnded(result.why === "replaced" ? result.reason : CLOSED);
    if (result.kind !== "ok") throw new Error(result.reason);
    return result.stdout;
  }

  private async panes(): Promise<Pane[]> {
    const format = formatOf(this.paneRow);
    return readRows(
      this.paneRow,
      await this.tmux(["list-panes", "-a", "-F", format]),
    );
  }

  private async changeReservation(
    id: string,
    command: "kill-pane" | `resize-pane -y ${number}`,
  ): Promise<void> {
    if (!/^%\d+$/.test(id)) throw new Error("Invalid tmux pane id");
    await this.tmux([
      "if-shell",
      "-F",
      "-t",
      id,
      this.predicate,
      `${command} -t ${id}`,
    ]);
  }

  private async remove(panes: Pane[]): Promise<void> {
    for (const id of new Set(
      panes.filter((pane) => pane.mine).map((pane) => pane.id),
    )) {
      await this.changeReservation(id, "kill-pane");
    }
  }

  private rejectedGeometry?: string;

  private async reserve(
    existing: Pane | undefined,
    height: number,
    source: Pane,
  ): Promise<Pane> {
    if (existing && existing.height === height) return existing;
    const shape = JSON.stringify([
      placeOf(source),
      existing && placeOf(existing),
      height,
    ]);
    const refusal = "tmux could not reserve the requested inset height";
    // A clamped split can itself emit layout events. Only retry it after
    // its inputs change, even if closing it restores the old source bounds.
    if (this.rejectedGeometry === shape) throw new InsetHeightError(refusal);
    let id = existing?.id;
    if (id) {
      try {
        await this.changeReservation(id, `resize-pane -y ${height}`);
      } catch (error) {
        await this.remove([existing!]);
        throw error;
      }
    } else {
      id = (
        await this.tmux([
          "split-window",
          "-d",
          "-v",
          "-l",
          String(height),
          "-t",
          this.target.pane,
          "-P",
          "-F",
          "#{pane_id}",
          ...reservationCommand(this.reservation, {
            executable: this.executable,
            socket: this.target.socket,
          }),
        ])
      ).trim();
      if (!/^%\d+$/.test(id))
        throw new Error("tmux did not return the reserved pane's id");
    }
    const actual = (await this.panes()).find(
      (pane) => pane.id === id && pane.mine,
    );
    if (!actual || actual.height !== height) {
      this.rejectedGeometry = shape;
      if (actual) await this.remove([actual]);
      throw new InsetHeightError(refusal);
    }
    this.rejectedGeometry = undefined;
    return actual;
  }

  async locate(
    height: number,
    preferred: Client | undefined,
    observations: ReadonlyMap<string, Availability>,
  ): Promise<LayoutResult> {
    try {
      return await this.place(height, preferred, observations);
    } catch (error) {
      // A server that ended took Claude's pane with it; one replaced at the
      // socket says so, so the session's ⚠ names the real cause.
      if (error instanceof ServerEnded)
        return { ...closed, issue: error.message };
      throw error;
    }
  }

  private async place(
    height: number,
    preferred: Client | undefined,
    observations: ReadonlyMap<string, Availability>,
  ): Promise<LayoutResult> {
    const [panes, clientRows] = await Promise.all([
      this.panes(),
      this.tmux(["list-clients", "-F", formatOf(CLIENT_ROW)]).then((out) =>
        readRows(CLIENT_ROW, out),
      ),
    ]);
    // Both reads are on the target's server, so a replacement between them
    // fails the later one and the two never describe different servers.
    // A window linked into several sessions lists its panes once in each,
    // with one window id.
    const original = panes.find((pane) => pane.id === this.target.pane);
    const owned = panes.filter((pane) => pane.mine);
    const hidden: PanelLayout = { kind: "layout", placement: "hidden" };
    if (original === undefined || !original.alive) return closed;
    const attached = clientRows
      .filter(
        (row) =>
          !row.control &&
          row.tty.startsWith("/dev/") &&
          row.window === original.window,
      )
      .map((row) => {
        const client = { tty: row.tty, pid: row.pid };
        const key = clientKey(client);
        // A client whose terminal has not reported yet is still locating it.
        const observation: Availability = observations.get(key) ?? {
          ...client,
          kind: "availability",
          state: "locating",
        };
        return { row, client, key, observation };
      });
    const preferredKey = preferred && clientKey(preferred);
    attached.sort(
      (a, b) =>
        Number(b.key === preferredKey) - Number(a.key === preferredKey) ||
        b.row.activity - a.row.activity,
    );
    const clients = attached.map((a) => a.client);
    const zoomed = original.zoomed;
    // [LAW:one-source-of-truth] The reserved strip follows the source pane's
    // columns. A user split can leave the old strip under two neighbours.
    // Zoom temporarily hides the real tiled geometry until the pane unzooms.
    // A split of a floating pane makes another independently positioned
    // floating pane. It cannot reserve rows in the terminal's tiled layout.
    if (original.floating) {
      await this.remove(owned);
      return {
        clients,
        layout: hidden,
        issue: "The window inset needs a tiled tmux pane",
      };
    }
    const floating = new Map(
      panes.flatMap(({ id, window, floating, borderLines }) =>
        window === original.window && floating
          ? [[id, borderLines === "none" ? 0 : 1] as const]
          : [],
      ),
    );
    const tiles =
      !zoomed && (owned.length || floating.size)
        ? layoutTiles(original.layout)
        : [];
    const below =
      owned.length && !zoomed ? tilesBelow(tiles, this.target.pane) : undefined;
    const reservation = owned.find(
      (pane) =>
        pane.window === original.window && (zoomed || below?.has(pane.id)),
    );
    const sourceVisible = !zoomed || original.active;
    let keep = reservation;
    await this.remove(owned.filter((pane) => !keep || pane.id !== keep.id));
    // [LAW:single-enforcer] The same client that supplies the viewport
    // supplies its pan offsets and status rows. Neither is portable to peers.
    let issue: string | undefined;
    for (const { row, client, observation } of attached) {
      if (observation.state === "locating" || observation.state === "hidden")
        continue;
      if (observation.state === "unavailable") {
        issue ??= observation.reason;
        continue;
      }
      if (!sourceVisible) continue;
      if (observation.state === "remeasuring") continue;
      if (!("columns" in observation)) {
        issue ??= observation.reason;
        continue;
      }
      if (zoomed) continue;
      const xOffset = row.offsetX;
      const yOffset =
        row.offsetY - (row.statusPosition === "top" ? row.statusRows : 0);
      // Where a pane's rows fall in the client's terminal.
      const bounds = ({ left, top, width, height }: Omit<Tile, "pane">) => ({
        column: left - xOffset,
        row: top - yOffset,
        width,
        height,
      });
      const fits = (box: ReturnType<typeof bounds>) =>
        box.column >= 0 &&
        box.row >= 0 &&
        box.column + box.width <= observation.columns &&
        box.row + box.height <= observation.rows;
      const anchor = keep ?? original;
      const bottom = anchor.top + anchor.height;
      // Include rows we already reserved so repeated observations have the
      // same limit. One divider separates the bar from Claude's pane.
      const usable = original.height + (keep ? keep.height : -1);
      const reserved = Math.min(height, Math.floor(usable / 2));
      if (reserved < 1) {
        if (height > 0)
          issue ??= "Claude's tmux pane is too small for the inset reservation";
        continue;
      }
      const prospective = bounds({
        ...anchor,
        top: bottom - reserved,
        height: reserved,
      });
      if (!fits(prospective)) {
        issue ??= "Reserved pane is outside the terminal viewport";
        continue;
      }
      // A native panel floats above the entire terminal window. Its inset
      // must yield even when only the border of a floating tmux pane covers it.
      const left = prospective.column + xOffset;
      const top = prospective.row + yOffset;
      const covered = tiles.some((tile) => {
        const border = floating.get(tile.pane);
        return (
          border !== undefined &&
          left < tile.left + tile.width + border &&
          tile.left - border < left + prospective.width &&
          top < tile.top + tile.height + border &&
          tile.top - border < top + prospective.height
        );
      });
      if (covered) return { clients, selected: client, layout: hidden };
      let actual: Pane;
      try {
        actual = await this.reserve(keep, reserved, original);
      } catch (error) {
        if (!(error instanceof InsetHeightError)) throw error;
        issue ??= error.message;
        keep = undefined;
        continue;
      }
      keep = actual;
      const box = bounds(actual);
      if (fits(box))
        return {
          clients,
          selected: client,
          layout: { kind: "layout", placement: "inset", ...client, ...box },
        };
      issue ??= "Reserved pane is outside the terminal viewport";
    }
    if (keep) {
      const pending = attached.some(
        (a) =>
          a.key === preferredKey &&
          (a.observation.state === "locating" ||
            a.observation.state === "remeasuring"),
      );
      const zoom =
        zoomed &&
        attached.some(
          (a) =>
            a.observation.state === "visible" && "columns" in a.observation,
        );
      if (!pending && !zoom) await this.remove([keep]);
    }
    return { clients, layout: hidden, issue };
  }
}
