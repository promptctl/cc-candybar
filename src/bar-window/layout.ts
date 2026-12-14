import { isPlainObject } from "../config/loader/validate-core.js";
import {
  reservationCommand,
  reservationPredicate,
  type Reservation,
} from "./reservation.js";
import {
  CLIENT_LAYOUT,
  PANE_LAYOUT,
  readPaneLayout,
  type PaneLayout,
} from "./layout-facts.js";
import type { Launcher } from "../proc/launcher.js";
import { runTmuxAsync, type Commands } from "../proc/tmux.js";
import type { PanelLayout } from "./panel-protocol.js";
import { clientKey, type Client, type Availability } from "./availability.js";

import type { TmuxHint } from "../tmux-hint.js";
import {
  splitRowsOf,
  splitStatuslineRows,
  type SplitRows,
} from "../utils/statusline-extent.js";

// The pane Claude runs in, on the server the host started this follower for.
export type TmuxTarget = Pick<TmuxHint, "socket" | "server" | "pane">;
interface LayoutResult {
  clients: Client[];
  selected?: Client;
  layout: PanelLayout;
  // The rows Claude's pane and the reserved strip divide between them, while
  // the strip takes rows from the pane, the window shown over it or not; null
  // while no strip does.
  splitRows: SplitRows | null;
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
  splitRows: null,
  closed: true,
  issue: CLOSED,
};

// The split embeds its unique owner in the pane's immutable start command.
// A title set later could race the first read or change during a user's session.
const panesFormat = (mine: string, source: string) =>
  `${PANE_LAYOUT}|${mine}|#{?#{==:#{pane_id},${source}},#{window_layout},}`;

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
const CLIENTS = `${CLIENT_LAYOUT}|#{client_activity}`;

function count(word: string | undefined): number {
  if (word === undefined || !/^\d+$/.test(word))
    throw new Error("tmux returned an invalid grid dimension");
  return Number(word);
}
function fields(output: string): string[][] {
  return output
    .split("\n")
    .filter(Boolean)
    .map((line) => line.split("|"));
}

// A pane as the follower reads it: its layout, whether this follower reserved
// it, and, for Claude's pane, its window's layout.
interface PaneRow extends PaneLayout {
  readonly mine: boolean;
  readonly windowLayout: string;
}
function paneRows(output: string): PaneRow[] {
  return output
    .split("\n")
    .filter(Boolean)
    .map((line) => {
      const [pane, mine, windowLayout = ""] = readPaneLayout(line);
      return { ...pane, mine: mine === "1", windowLayout };
    });
}
// What a resize is asked of: a pane's place and size.
const placed = (pane: PaneRow | undefined) =>
  pane && [
    pane.pane,
    pane.session,
    pane.window,
    pane.left,
    pane.top,
    pane.width,
    pane.height,
  ];

export class WindowLayout {
  private readonly predicate: string;
  constructor(
    private readonly launcher: Pick<Launcher, "launch">,
    readonly target: TmuxTarget,
    private readonly reservation: Reservation,
    // The tmux this follower runs, which the reservation pane calls back.
    private readonly executable: string,
  ) {
    this.predicate = reservationPredicate(reservation.title);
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

  private async panes(): Promise<PaneRow[]> {
    return paneRows(
      await this.tmux([
        "list-panes",
        "-a",
        "-F",
        panesFormat(this.predicate, this.target.pane),
      ]),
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

  private async remove(panes: PaneRow[]): Promise<void> {
    for (const id of new Set(
      panes.filter((row) => row.mine).map((row) => row.pane),
    )) {
      await this.changeReservation(id, "kill-pane");
    }
  }

  private rejectedGeometry?: string;

  private async reserve(
    existing: PaneRow | undefined,
    height: number,
    source: PaneRow,
  ): Promise<PaneRow> {
    if (existing?.height === height) return existing;
    const shape = JSON.stringify([placed(source), placed(existing), height]);
    const refusal = "tmux could not reserve the requested inset height";
    // A clamped split can itself emit layout events. Only retry it after
    // its inputs change, even if closing it restores the old source bounds.
    if (this.rejectedGeometry === shape) throw new InsetHeightError(refusal);
    let id = existing?.pane;
    if (id) {
      try {
        await this.changeReservation(id, `resize-pane -y ${height}`);
      } catch (error) {
        // A strip tmux would not resize is removed. The pass goes on knowing
        // none stands, so the split it reports is the one tmux holds.
        await this.remove([existing!]);
        throw new InsetHeightError(`${refusal}: ${String(error)}`);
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
      (pane) => pane.pane === id && pane.mine,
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
      this.tmux(["list-clients", "-F", CLIENTS]).then(fields),
    ]);
    // Both reads are on the target's server, so a replacement between them
    // fails the later one and the two never describe different servers.
    const source = panes.filter((row) => row.pane === this.target.pane);
    const owned = panes.filter((row) => row.mine);
    const hidden: PanelLayout = { kind: "layout", placement: "hidden" };
    // A pane kept after Claude's process exited holds no Claude.
    if (!source[0]?.runs) return closed;
    const attached = clientRows
      .filter(
        (row) =>
          row[4] === "0" &&
          row[0]?.startsWith("/dev/") &&
          source.some(
            (pane) => pane.session === row[2] && pane.window === row[3],
          ),
      )
      .map((row) => {
        const client = { tty: row[0]!, pid: count(row[1]) };
        return {
          row,
          client,
          key: clientKey(client),
          observation: observations.get(clientKey(client)),
        };
      });
    const preferredKey = preferred && clientKey(preferred);
    attached.sort(
      (a, b) =>
        Number(b.key === preferredKey) - Number(a.key === preferredKey) ||
        count(b.row[9]) - count(a.row[9]),
    );
    const clients = attached.map((a) => a.client);
    const original = source[0];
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
        splitRows: null,
        issue: "The window inset needs a tiled tmux pane",
      };
    }
    const floating = new Map(
      panes.flatMap((row) =>
        row.window === original.window && row.floating
          ? [[row.pane, row.floating.border] as const]
          : [],
      ),
    );
    const tiles =
      !zoomed && (owned.length || floating.size)
        ? layoutTiles(original.windowLayout)
        : [];
    const below =
      owned.length && !zoomed ? tilesBelow(tiles, this.target.pane) : undefined;
    const reservation = owned.find(
      (row) =>
        row.window === original.window && (zoomed || below?.has(row.pane)),
    );
    const sourceVisible = !zoomed || original.active;
    let keep = reservation;
    // [LAW:one-source-of-truth] The rows Claude's pane and the strip divide,
    // the divider between them aside. Splitting the strip off the pane or
    // removing it leaves the sum. So does a resize, unless a pane tiled below
    // the strip gives the rows: then the next read measures the new sum
    // (src/utils/statusline-extent.ts).
    const splitRows = original.height + (keep ? keep.height : -1);
    // A strip takes rows from Claude's pane while it stands in the tiled
    // layout. A zoom shows the pane whole.
    const standing = (strip: PaneRow | undefined): SplitRows | null =>
      strip && !zoomed ? splitRowsOf(splitRows) : null;
    await this.remove(owned.filter((row) => row.pane !== keep?.pane));
    // [LAW:single-enforcer] The same client that supplies the viewport
    // supplies its pan offsets and status rows. Neither is portable to peers.
    let issue: string | undefined;
    for (const { row, client, observation } of attached) {
      if (
        !observation ||
        observation.state === "locating" ||
        observation.state === "hidden"
      )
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
      const status = row[8] === "on" ? 1 : row[8] === "off" ? 0 : count(row[8]);
      const xOffset = count(row[5] || "0");
      const yOffset = count(row[6] || "0") - (row[7] === "top" ? status : 0);
      const bounds = (pane: PaneRow, top: number, rows: number) => ({
        column: pane.left - xOffset,
        row: top - yOffset,
        width: pane.width,
        height: rows,
      });
      const fits = (box: ReturnType<typeof bounds>) =>
        box.column >= 0 &&
        box.row >= 0 &&
        box.column + box.width <= observation.columns &&
        box.row + box.height <= observation.rows;
      const anchor = keep ?? original;
      const bottom = anchor.top + anchor.height;
      // [LAW:one-source-of-truth] The strip stands no taller than the
      // statusline Claude Code shows beside it (src/utils/statusline-extent.ts).
      const reserved = Math.min(height, splitStatuslineRows(splitRows));
      if (reserved < 1) {
        if (height > 0)
          issue ??= "Claude's tmux pane is too small for the inset reservation";
        continue;
      }
      const prospective = bounds(anchor, bottom - reserved, reserved);
      if (!fits(prospective)) {
        issue ??= "Reserved pane is outside the terminal viewport";
        continue;
      }
      // A native panel floats above the entire terminal window. Its inset
      // must yield even when only the border of a floating tmux pane covers it.
      const covered = tiles.some((tile) => {
        const border = floating.get(tile.pane);
        if (border === undefined) return false;
        const left = prospective.column + xOffset,
          top = prospective.row + yOffset;
        return (
          left < tile.left + tile.width + border &&
          tile.left - border < left + prospective.width &&
          top < tile.top + tile.height + border &&
          tile.top - border < top + prospective.height
        );
      });
      if (covered)
        return {
          clients,
          selected: client,
          layout: hidden,
          splitRows: standing(keep),
        };
      let actual: PaneRow;
      try {
        actual = await this.reserve(keep, reserved, original);
      } catch (error) {
        if (!(error instanceof InsetHeightError)) throw error;
        issue ??= error.message;
        keep = undefined;
        continue;
      }
      keep = actual;
      const box = bounds(actual, actual.top, actual.height);
      if (fits(box))
        return {
          clients,
          selected: client,
          layout: { kind: "layout", placement: "inset", ...client, ...box },
          splitRows: standing(actual),
        };
      issue ??= "Reserved pane is outside the terminal viewport";
    }
    if (keep) {
      const pending = attached.some(
        (a) =>
          a.key === preferredKey &&
          (!a.observation ||
            a.observation.state === "locating" ||
            a.observation.state === "remeasuring"),
      );
      const zoom =
        zoomed &&
        attached.some(
          (a) =>
            a.observation?.state === "visible" && "columns" in a.observation,
        );
      if (!pending && !zoom) {
        await this.remove([keep]);
        keep = undefined;
      }
    }
    return { clients, layout: hidden, splitRows: standing(keep), issue };
  }
}
