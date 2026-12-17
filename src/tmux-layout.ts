import { PANE_ID } from "./tmux-hint.js";
import { paneSplitOf, type PaneSplit } from "./render/statusline-geometry.js";

// [LAW:one-source-of-truth] The tmux facts a pane's place is read from. A
// window follower and the bar pane read them, and the host's observer of the
// server reads the same formats whenever the server may have changed, waking
// followers only when what they show differs. A field a follower lays out from that is missing
// here would move without waking it.
// Each field of a pane's row, in the order tmux prints it: the format and its
// reader both follow this map, so a field is read where it is printed.
const PANE_FIELDS = {
  pane: "#{pane_id}",
  session: "#{session_id}",
  window: "#{window_id}",
  left: "#{pane_left}",
  top: "#{pane_top}",
  width: "#{pane_width}",
  height: "#{pane_height}",
  zoomed: "#{window_zoomed_flag}",
  active: "#{pane_active}",
  // A pane runs a process as the host's observer reads it: one kept after
  // its process exited has no pid.
  running: "#{?pane_pid,1,0}",
  floating: "#{?pane_floating_flag,#{pane-border-lines},}",
} as const;
type PaneField = keyof typeof PANE_FIELDS;
const PANE_KEYS = Object.keys(PANE_FIELDS) as PaneField[];
export const PANE_LAYOUT = PANE_KEYS.map((key) => PANE_FIELDS[key]).join("|");

// Each field of a client's row, in the order tmux prints it.
const CLIENT_FIELDS = {
  tty: "#{client_tty}",
  pid: "#{client_pid}",
  session: "#{session_id}",
  window: "#{window_id}",
  control: "#{client_control_mode}",
  // A client that has not panned prints no offset, and is panned by none.
  offsetX: "#{?window_offset_x,#{window_offset_x},0}",
  offsetY: "#{?window_offset_y,#{window_offset_y},0}",
  statusPosition: "#{status-position}",
  // The rows tmux's status line takes, spelt as its `status` option has them.
  statusRows: "#{status}",
} as const;
type ClientField = keyof typeof CLIENT_FIELDS;
const CLIENT_KEYS = Object.keys(CLIENT_FIELDS) as ClientField[];
export const CLIENT_LAYOUT = CLIENT_KEYS.map((key) => CLIENT_FIELDS[key]).join(
  "|",
);

// One pane in one window it is linked into, as a `PANE_LAYOUT` row says.
export interface PaneLayout {
  readonly pane: string;
  readonly session: string;
  readonly window: string;
  readonly left: number;
  readonly top: number;
  readonly width: number;
  readonly height: number;
  // Whether its window is zoomed, which hides the tiled geometry until it
  // unzooms.
  readonly zoomed: boolean;
  readonly active: boolean;
  // A pane kept after its process exited runs nothing.
  readonly running: boolean;
  // [LAW:types-are-the-program] The cells of border a floating pane draws
  // around itself; null for a pane tiled in its window's layout.
  readonly floating: 0 | 1 | null;
}

// Where a pane is tiled, which is the same in every session its window is
// linked into.
export type PaneGeometry = Omit<PaneLayout, "session">;

// How many `|`-separated fields a `PANE_LAYOUT` row holds; a read that asks
// for more holds them after these.
export const PANE_LAYOUT_FIELDS = PANE_KEYS.length;

// [LAW:parse-dont-validate] The one reader of a count a tmux row prints.
export const count = (word: string | undefined): number => {
  if (word === undefined || !/^\d+$/.test(word))
    throw new Error("tmux returned an invalid count");
  return Number(word);
};
const flag = (word: string): boolean => {
  if (word !== "0" && word !== "1")
    throw new Error("tmux returned an invalid pane flag");
  return word === "1";
};
const id = (pattern: RegExp, word: string): string => {
  if (!pattern.test(word))
    throw new Error("tmux returned an invalid pane layout identity");
  return word;
};

// [LAW:parse-dont-validate] The one reader of a `PANE_LAYOUT` row's fields,
// for the host's observer and a window follower alike.
export function readPaneLayout(fields: readonly string[]): PaneLayout {
  if (fields.length !== PANE_LAYOUT_FIELDS)
    throw new Error("tmux returned an incomplete pane layout row");
  const row = Object.fromEntries(
    PANE_KEYS.map((key, at) => [key, fields[at]!]),
  ) as Record<PaneField, string>;
  return {
    pane: id(PANE_ID, row.pane),
    session: id(/^\$\d+$/, row.session),
    window: id(/^@\d+$/, row.window),
    left: count(row.left),
    top: count(row.top),
    width: count(row.width),
    height: count(row.height),
    zoomed: flag(row.zoomed),
    active: flag(row.active),
    running: flag(row.running),
    floating: row.floating === "" ? null : row.floating === "none" ? 0 : 1,
  };
}

// One client, as a `CLIENT_LAYOUT` row says.
export interface ClientLayout {
  readonly tty: string;
  readonly pid: number;
  readonly session: string;
  readonly window: string;
  readonly control: boolean;
  // How far the client has panned its view of the window.
  readonly offsetX: number;
  readonly offsetY: number;
  readonly statusPosition: "top" | "bottom";
  readonly statusRows: number;
}

// How many `|`-separated fields a `CLIENT_LAYOUT` row holds; a read that asks
// for more holds them after these.
export const CLIENT_LAYOUT_FIELDS = CLIENT_KEYS.length;

const statusPosition = (word: string): "top" | "bottom" => {
  if (word !== "top" && word !== "bottom")
    throw new Error("tmux returned an invalid status position");
  return word;
};
const statusRows = (word: string): number =>
  word === "on" ? 1 : word === "off" ? 0 : count(word);

// [LAW:parse-dont-validate] The one reader of a `CLIENT_LAYOUT` row's fields.
export function readClientLayout(fields: readonly string[]): ClientLayout {
  if (fields.length !== CLIENT_LAYOUT_FIELDS)
    throw new Error("tmux returned an incomplete client layout row");
  const row = Object.fromEntries(
    CLIENT_KEYS.map((key, at) => [key, fields[at]!]),
  ) as Record<ClientField, string>;
  return {
    tty: row.tty,
    pid: count(row.pid),
    session: id(/^\$\d+$/, row.session),
    window: id(/^@\d+$/, row.window),
    control: flag(row.control),
    offsetX: count(row.offsetX),
    offsetY: count(row.offsetY),
    statusPosition: statusPosition(row.statusPosition),
    statusRows: statusRows(row.statusRows),
  };
}

// A window and its tiled layout, as a `WINDOW_LAYOUT` row says.
export const WINDOW_LAYOUT = "#{window_id}|#{window_layout}";

// [LAW:types-are-the-program] A cell of a window's tiled layout, as tmux keeps
// it: a pane, or cells standing side by side (left-right) or stacked
// (top-bottom). A floating pane stands over the tiles and is no cell of them.
export type LayoutCell =
  | { readonly kind: "pane"; readonly pane: string }
  | {
      readonly kind: "left-right" | "top-bottom";
      readonly cells: readonly LayoutCell[];
    };

const invalidLayout = () => new Error("tmux returned an invalid window layout");

// tmux 3.8 prints a versioned JSON tree to all but a control client: `t` is
// `p` for a pane, `h` for left-right and `v` for top-bottom, and a floating
// pane is listed among a cell's children with its stacking order `z`.
function jsonCell(node: unknown): LayoutCell {
  if (typeof node !== "object" || node === null) throw invalidLayout();
  const { t, I, c } = node as Record<string, unknown>;
  if (t === "p" && typeof I === "string" && PANE_ID.test(I))
    return { kind: "pane", pane: I };
  if ((t === "h" || t === "v") && Array.isArray(c))
    return {
      kind: t === "h" ? "left-right" : "top-bottom",
      cells: c
        .filter(
          (child) =>
            !(typeof child === "object" && child !== null && "z" in child),
        )
        .map(jsonCell),
    };
  throw invalidLayout();
}

function jsonLayout(text: string): LayoutCell {
  const tree = JSON.parse(text) as { V?: unknown; L?: unknown };
  if (tree.V !== 2)
    throw new Error("tmux returned an unknown window layout version");
  return jsonCell(tree.L);
}

// Older servers, and 3.8 to a control client, print a checksum and then the
// compact form, which lists tiles alone: `WxH,X,Y` and a pane's `,id`, or its
// cells in `{…}` (left-right) or `[…]` (top-bottom).
const COMPACT_CELL = /\d+x\d+,\d+,\d+(?:,(\d+))?/y;
function compactCell(text: string, at: { index: number }): LayoutCell {
  COMPACT_CELL.lastIndex = at.index;
  const head = COMPACT_CELL.exec(text);
  if (!head) throw invalidLayout();
  at.index = COMPACT_CELL.lastIndex;
  if (head[1] !== undefined) return { kind: "pane", pane: "%" + head[1] };
  const open = text[at.index];
  if (open !== "{" && open !== "[") throw invalidLayout();
  const cells: LayoutCell[] = [];
  do {
    at.index += 1;
    cells.push(compactCell(text, at));
  } while (text[at.index] === ",");
  if (text[at.index] !== (open === "{" ? "}" : "]")) throw invalidLayout();
  at.index += 1;
  return { kind: open === "{" ? "left-right" : "top-bottom", cells };
}

function compactLayout(text: string): LayoutCell {
  if (!/^[0-9a-f]{4},/.test(text)) throw invalidLayout();
  const at = { index: 5 };
  const root = compactCell(text, at);
  if (at.index !== text.length) throw invalidLayout();
  return root;
}

// [LAW:parse-dont-validate] The reader of a window's layout tree, in either
// form tmux prints it.
export function readWindowLayout(fields: readonly string[]): {
  readonly window: string;
  readonly root: LayoutCell;
} {
  const [window = "", layout = ""] = fields;
  if (fields.length !== 2 || !/^@\d+$/.test(window))
    throw new Error("tmux returned an incomplete window layout row");
  return {
    window,
    root: layout.startsWith("{") ? jsonLayout(layout) : compactLayout(layout),
  };
}

// [LAW:types-are-the-program] How a strip's height meets Claude's pane. tmux
// changes a pane's height at the border below the row it stands in (above it
// when that row is last), a row being a cell of the pane's nearest top-bottom
// cell, whose panes all stand the row's height.
export type StripSizing =
  // Claude's pane and the strip stand in neighbouring rows of one top-bottom
  // cell, so a resize of the upper row moves rows across the border between
  // them alone: what the two hold together holds still.
  | {
      readonly kind: "trades";
      readonly split: PaneSplit;
      readonly strip: "above" | "below";
    }
  // Claude's pane stands outside the top-bottom cell the strip changes height
  // in: a resize of the strip never reaches it.
  | { readonly kind: "apart" }
  // Anywhere else a resize of the strip moves Claude's pane with it, or a
  // share of the change, or takes the rows of a pane between them, or, in no
  // top-bottom cell, moves nothing; and while the window is zoomed it would
  // unzoom it. The strip keeps the rows the person gives it.
  | { readonly kind: "held" };

// One step down a layout toward a pane: a cell, and which of its cells holds
// the pane.
interface Step {
  readonly cell: Exclude<LayoutCell, { kind: "pane" }>;
  readonly index: number;
}

function pathTo(cell: LayoutCell, pane: string): readonly Step[] | null {
  if (cell.kind === "pane") return cell.pane === pane ? [] : null;
  for (const [index, child] of cell.cells.entries()) {
    const below = pathTo(child, pane);
    if (below) return [{ cell, index }, ...below];
  }
  return null;
}

// The row a pane stands in, as a step from its nearest top-bottom cell.
const rowOf = (path: readonly Step[]): Step | undefined =>
  path.findLast((step) => step.cell.kind === "top-bottom");

// [LAW:single-enforcer] The one account of how a strip changes height beside
// Claude's pane, read off `root`, the layout of Claude's window. The bar
// pane's resize and the bound on every surface both read it.
export function stripSizing(
  claude: PaneGeometry,
  strip: PaneGeometry,
  root: LayoutCell,
): StripSizing {
  const toClaude = pathTo(root, claude.pane);
  const toStrip = pathTo(root, strip.pane);
  // A strip in another window, or either one floating, never meets the tiles
  // the other stands in.
  if (!toClaude || !toStrip) return { kind: "apart" };
  if (claude.zoomed) return { kind: "held" };
  const stripRow = rowOf(toStrip);
  if (!stripRow) return { kind: "held" };
  const claudeRow = rowOf(toClaude);
  if (!claudeRow || !toClaude.some((step) => step.cell === stripRow.cell))
    return { kind: "apart" };
  return claudeRow.cell === stripRow.cell &&
    Math.abs(claudeRow.index - stripRow.index) === 1
    ? {
        kind: "trades",
        split: paneSplitOf(claude.height + strip.height),
        strip: stripRow.index > claudeRow.index ? "below" : "above",
      }
    : { kind: "held" };
}
