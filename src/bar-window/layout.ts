import { isPlainObject } from "../config/loader/validate-core.js";
import {
  CLIENT_LAYOUT,
  CLIENT_LAYOUT_FIELDS,
  PANE_LAYOUT,
  PANE_LAYOUT_FIELDS,
  count,
  readClientLayout,
  readPaneLayout,
  type ClientLayout,
  type PaneLayout,
} from "../tmux-layout.js";
import { PANE_ID } from "../tmux-hint.js";
import type { Launcher } from "../proc/launcher.js";
import { runTmuxAsync, type Commands } from "../proc/tmux.js";
import type { PanelLayout } from "./panel-protocol.js";
import { clientKey, type Client, type Availability } from "./availability.js";
import { statuslinePlace } from "../render/statusline-geometry.js";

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

// One row of the follower's pane read: the pane and, on Claude's pane alone,
// the layout its window shows, which while zoomed holds the zoomed pane and
// the floating panes kept above it.
interface PaneRow {
  readonly layout: PaneLayout;
  readonly windowLayout: string;
}

// One row of the follower's client read: the client and how recently it was
// active.
interface ClientRow {
  readonly layout: ClientLayout;
  readonly activity: number;
}

class ServerEnded extends Error {}

const CLOSED = "Claude's tmux pane closed";
const closed: LayoutResult = {
  clients: [],
  layout: { kind: "layout", placement: "hidden" },
  closed: true,
  issue: CLOSED,
};

const panesFormat = (source: string) =>
  `${PANE_LAYOUT}|#{?#{==:#{pane_id},${source}},#{window_visible_layout},}`;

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
      PANE_ID.test(node.I) &&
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

// A client's activity only orders clients. It moves on every keystroke, which
// tmux reports no event for, so nothing wakes a follower when it alone moves.
const CLIENTS = `${CLIENT_LAYOUT}|#{client_activity}`;

function fields(output: string): string[][] {
  return output
    .split("\n")
    .filter(Boolean)
    .map((line) => line.split("|"));
}

export class WindowLayout {
  constructor(
    private readonly launcher: Pick<Launcher, "launch">,
    readonly target: TmuxTarget,
  ) {}

  // [LAW:single-enforcer] Every read is made on the server the target names,
  // so a server replaced at the socket is one that ended: the runner's `gone`
  // covers it, whether or not the host observes it.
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
    return fields(
      await this.tmux([
        "list-panes",
        "-a",
        "-F",
        panesFormat(this.target.pane),
      ]),
    ).map((row) => {
      if (row.length !== PANE_LAYOUT_FIELDS + 1)
        throw new Error("tmux returned an incomplete pane row");
      return {
        layout: readPaneLayout(row.slice(0, PANE_LAYOUT_FIELDS)),
        windowLayout: row[PANE_LAYOUT_FIELDS]!,
      };
    });
  }

  private async clients(): Promise<ClientRow[]> {
    return fields(await this.tmux(["list-clients", "-F", CLIENTS])).map(
      (row) => {
        if (row.length !== CLIENT_LAYOUT_FIELDS + 1)
          throw new Error("tmux returned an incomplete client row");
        return {
          layout: readClientLayout(row.slice(0, CLIENT_LAYOUT_FIELDS)),
          activity: count(row[CLIENT_LAYOUT_FIELDS]),
        };
      },
    );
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
      this.clients(),
    ]);
    // Both reads are on the target's server, so a replacement between them
    // fails the later one and the two never describe different servers.
    // A window linked into several sessions lists its panes once in each,
    // with one window id.
    const original = panes.find((row) => row.layout.pane === this.target.pane);
    const hidden: PanelLayout = { kind: "layout", placement: "hidden" };
    // A pane kept after Claude's process exited holds no Claude.
    if (original === undefined || !original.layout.running) return closed;
    const claude = original.layout;
    const attached = clientRows
      .filter(
        ({ layout }) =>
          !layout.control &&
          layout.tty.startsWith("/dev/") &&
          layout.window === claude.window,
      )
      .map(({ layout, activity }) => {
        const client = { tty: layout.tty, pid: layout.pid };
        const key = clientKey(client);
        // A client whose terminal has not reported yet is still locating it.
        const observation: Availability = observations.get(key) ?? {
          ...client,
          kind: "availability",
          state: "locating",
        };
        return { layout, activity, client, key, observation };
      });
    const preferredKey = preferred && clientKey(preferred);
    attached.sort(
      (a, b) =>
        Number(b.key === preferredKey) - Number(a.key === preferredKey) ||
        b.activity - a.activity,
    );
    const clients = attached.map((a) => a.client);
    // Zoom hides every pane but the zoomed one, and the floating panes kept
    // above it, until the window unzooms.
    const floating = new Map(
      panes.flatMap(({ layout }) =>
        layout.window === claude.window &&
        layout.floating !== null &&
        layout.pane !== claude.pane
          ? [[layout.pane, layout.floating] as const]
          : [],
      ),
    );
    const tiles = floating.size ? layoutTiles(original.windowLayout) : [];
    const sourceVisible = !claude.zoomed || claude.active;
    // [LAW:one-source-of-truth] The panel lies over the rows Claude Code
    // draws its statusline in, which Claude's pane alone decides, so the
    // window reserves no rows of its own.
    // [LAW:escape-local-minima] exception: those are the rows Claude Code's
    // fullscreen footer draws it in, which a classic session's footer reaches
    // only once its transcript fills the pane. The escape finds the
    // statusline's rows on the pane's screen.
    const statusline = statuslinePlace(claude.height, height);
    const left = claude.left,
      top = claude.top + statusline.top;
    // [LAW:single-enforcer] The same client that supplies the viewport
    // supplies its pan offsets and status rows. Neither is portable to peers.
    let issue: string | undefined;
    for (const { layout: row, client, observation } of attached) {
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
      // Until the page reports its content's rows, and while Claude's pane is
      // too short for Claude Code to show a statusline, there is nothing to
      // lay.
      if (statusline.rows < 1) continue;
      const xOffset = row.offsetX;
      const yOffset =
        row.offsetY - (row.statusPosition === "top" ? row.statusRows : 0);
      const box = {
        column: left - xOffset,
        row: top - yOffset,
        width: claude.width,
        height: statusline.rows,
      };
      if (
        box.column < 0 ||
        box.row < 0 ||
        box.column + box.width > observation.columns ||
        box.row + box.height > observation.rows
      ) {
        issue ??= "Claude's statusline is outside the terminal viewport";
        continue;
      }
      // A native panel floats above the entire terminal window. It must yield
      // even when only the border of a floating tmux pane covers the rows.
      const covered = tiles.some((tile) => {
        const border = floating.get(tile.pane);
        if (border === undefined) return false;
        return (
          left < tile.left + tile.width + border &&
          tile.left - border < left + box.width &&
          top < tile.top + tile.height + border &&
          tile.top - border < top + box.height
        );
      });
      return {
        clients,
        selected: client,
        layout: covered
          ? hidden
          : { kind: "layout", placement: "inset", ...client, ...box },
      };
    }
    return { clients, layout: hidden, issue };
  }
}
