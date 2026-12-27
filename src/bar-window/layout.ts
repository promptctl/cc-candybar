import { isPlainObject } from "../config/loader/validate-core.js";
import {
  count,
  readClientLayout,
  type ClientLayout,
  type PaneGeometry,
} from "../tmux-layout.js";
import { PANE_ID } from "../tmux-hint.js";
import type { PanelLayout } from "./panel-protocol.js";
import { clientKey, type Client, type Availability } from "./availability.js";
import {
  printedRows,
  type MarkedRows,
  type PrintedRows,
} from "../render/printed-statusline.js";

export type InsetLayout = PanelLayout & { readonly placement: "inset" };

// [LAW:types-are-the-program] Where a panel goes: over one viewer's cells,
// hidden for an ordinary reason, or nowhere for a failure the bar shows.
export type Placement =
  | { readonly kind: "inset"; readonly layout: InsetLayout }
  | { readonly kind: "hidden"; readonly reason: string }
  | { readonly kind: "failed"; readonly issue: string };

export interface LayoutResult {
  readonly clients: Client[];
  readonly selected?: Client;
  readonly placement: Placement;
}

// [LAW:single-enforcer] The one way to hide a panel, which says why: the
// panel reports it as its presence's cause.
export const hiddenBecause = (reason: string): PanelLayout => ({
  kind: "layout",
  placement: "hidden",
  reason,
});

// [LAW:one-source-of-truth] What a panel is told of a placement: its cells,
// or hidden with the reason, a failure's being its issue.
export const layoutOf = (placement: Placement): PanelLayout =>
  placement.kind === "inset"
    ? placement.layout
    : hiddenBecause(
        placement.kind === "hidden" ? placement.reason : placement.issue,
      );

// The failure a placement shows on the bar, or none.
export const issueOf = (placement: Placement): string =>
  placement.kind === "failed" ? placement.issue : "";

interface ClientRow {
  readonly layout: ClientLayout;
  readonly activity: number;
}

type FloatingTile = Tile & { border: number };

export interface PanelView {
  readonly clients: readonly ClientRow[];
  readonly floats: ReadonlyMap<string, readonly FloatingTile[]>;
}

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

// [LAW:one-source-of-truth] A linked window has one visible layout. Its
// unzoomed tree can include floats that are absent from the zoomed view.
export function readPanelView(
  clientRows: readonly string[],
  visible: ReadonlyMap<string, string>,
  panes: ReadonlyMap<string, PaneGeometry>,
): PanelView {
  const clients = clientRows.map((row) => {
    const fields = row.split("|");
    const activity = count(fields.pop());
    return { layout: readClientLayout(fields), activity };
  });
  const floats = new Map<string, FloatingTile[]>();
  for (const pane of panes.values()) {
    if (pane.floating === null || floats.has(pane.window)) continue;
    const tiles = layoutTiles(visible.get(pane.window)!);
    floats.set(
      pane.window,
      tiles.flatMap((tile) => {
        const border = panes.get(tile.pane)?.floating;
        return border == null ? [] : [{ ...tile, border }];
      }),
    );
  }
  return { clients, floats };
}

// What a terminal's screen last showed of Claude's statusline: nothing yet,
// the row its bottommost mark is on or null for none, or why the read failed.
export type ScreenMarks =
  | { readonly kind: "unread" }
  | { readonly kind: "read"; readonly run: MarkedRows | null }
  | { readonly kind: "failed"; readonly reason: string };

// [LAW:types-are-the-program] Where a panel goes over a terminal tab that
// holds only Claude: the rows Claude printed, ending at its marked bottom, across the
// whole grid. The tab's own observation says whether it shows, and the mark
// says where the rows start.
export function placeScreen(
  observation: Availability,
  marks: ScreenMarks,
  printed: number,
): Placement {
  switch (observation.state) {
    case "locating":
      return { kind: "hidden", reason: "Claude's terminal is being located" };
    case "remeasuring":
      return { kind: "hidden", reason: "Claude's terminal is being measured" };
    case "hidden":
      return { kind: "hidden", reason: observation.reason };
    case "unavailable":
    case "visible":
      return { kind: "failed", issue: observation.reason };
    case "measured":
      return placeMarks(observation, marks, printed);
  }
}

function placeMarks(
  grid: Extract<Availability, { state: "measured" }>,
  marks: ScreenMarks,
  printed: number,
): Placement {
  if (marks.kind === "unread")
    return {
      kind: "hidden",
      reason: "Claude's terminal screen has not been read yet",
    };
  if (marks.kind === "failed") return { kind: "failed", issue: marks.reason };
  const statusline = printedRows(marks.run, printed);
  if (!statusline)
    return {
      kind: "hidden",
      reason: "Claude's statusline is not on its terminal's screen",
    };
  // [LAW:no-silent-failure] The mark's row and the grid are measured from
  // the same glyph bounds, so rows outside it, above or below, are a
  // measurement that failed, not rows out of view.
  if (statusline.top < 0 || statusline.top + statusline.rows > grid.rows)
    return {
      kind: "failed",
      issue: "Claude's statusline is outside the terminal viewport",
    };
  const { pid, tty } = grid;
  return {
    kind: "inset",
    layout: {
      kind: "layout",
      placement: "inset",
      pid,
      tty,
      column: 0,
      row: statusline.top,
      width: grid.columns,
      height: statusline.rows,
    },
  };
}

export function placePanel(
  view: PanelView,
  claude: PaneGeometry,
  statusline: PrintedRows | null,
  preferred: Client | undefined,
  observations: ReadonlyMap<string, Availability>,
): LayoutResult {
  const attached = view.clients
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
  const tiles = view.floats.get(claude.window) ?? [];
  const sourceVisible = !claude.zoomed || claude.active;
  if (!statusline || statusline.top + statusline.rows > claude.height)
    return {
      clients,
      placement: {
        kind: "hidden",
        reason: "Claude's statusline is not printed in its pane",
      },
    };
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
    if (observation.state === "visible") {
      issue ??= observation.reason;
      continue;
    }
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
      if (tile.pane === claude.pane) return false;
      const { border } = tile;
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
      placement: covered
        ? {
            kind: "hidden",
            reason: "A floating tmux pane covers Claude's statusline",
          }
        : {
            kind: "inset",
            layout: { kind: "layout", placement: "inset", ...client, ...box },
          },
    };
  }
  return {
    clients,
    placement: issue
      ? { kind: "failed", issue }
      : { kind: "hidden", reason: "No terminal shows Claude's statusline" },
  };
}
