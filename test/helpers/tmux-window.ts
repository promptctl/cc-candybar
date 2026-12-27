import {
  PANE_LAYOUT,
  WINDOW_LAYOUT,
  readWindowLayout,
} from "../../src/tmux-layout";
import type {
  ServerGeometry,
  TiledPane,
} from "../../src/daemon/pane-visibility";

// One cell of a window's tiled layout, with the rows it stands.
export type Cell =
  | { readonly kind: "pane"; readonly pane: string; height: number }
  | {
      readonly kind: "top-bottom" | "left-right";
      readonly cells: Cell[];
      height: number;
    };
type Split = Exclude<Cell, { kind: "pane" }>;

export const pane = (id: string, height: number): Cell => ({
  kind: "pane",
  pane: id,
  height,
});
// Cells stacked top to bottom, a border row between each two.
export const rows = (...cells: Cell[]): Cell => ({
  kind: "top-bottom",
  cells,
  height: cells.reduce((sum, cell) => sum + cell.height, cells.length - 1),
});
// Cells side by side, each standing the row's height.
export const columns = (...cells: Cell[]): Cell => {
  const height = cells[0]!.height;
  if (cells.some((cell) => cell.height !== height))
    throw new Error("cells side by side stand one height");
  return { kind: "left-right", cells, height };
};

// The rows a cell can give up, each pane keeping one (tmux's
// `layout_resize_check`).
function room(cell: Cell): number {
  if (cell.kind === "pane") return Math.max(0, cell.height - 1);
  const rooms = cell.cells.map(room);
  return cell.kind === "top-bottom"
    ? rooms.reduce((sum, r) => sum + r, 0)
    : Math.min(...rooms);
}

// A cell grows or shrinks by `change`: side by side, each of its cells by all
// of it; stacked, a row at a time across its cells in turn (tmux's
// `layout_resize_adjust`).
function adjust(cell: Cell, change: number): void {
  cell.height += change;
  if (cell.kind === "pane") return;
  if (cell.kind === "left-right") {
    for (const child of cell.cells) adjust(child, change);
    return;
  }
  let left = change;
  while (left !== 0) {
    const before = left;
    for (const child of cell.cells) {
      if (left > 0) {
        adjust(child, 1);
        left -= 1;
      } else if (left < 0 && room(child) > 0) {
        adjust(child, -1);
        left += 1;
      }
    }
    if (left === before) throw new Error("no cell has rows to give up");
  }
}

// One tmux window's tiled layout, moving rows as tmux 3.8 does (probed on a
// private server): `resize-pane -y` climbs from the pane to its nearest
// top-bottom cell and moves the border below the row holding the pane, or
// above it when that row is last. A row that grows takes from the next row
// with rows to give, then from the rows before it; one that shrinks gives to
// the row after it. So a strip resized beside a third pane takes that pane's
// rows, and one sharing a row with Claude's pane drags it along.
export class TmuxWindow {
  // Whether the window is zoomed, which every pane's row reports.
  zoomed = false;

  constructor(
    private root: Cell,
    readonly window = "@1",
    readonly width = 80,
  ) {}

  // The cells from the root down to a pane.
  private path(id: string): Cell[] {
    const walk = (cell: Cell): Cell[] | null => {
      if (cell.kind === "pane") return cell.pane === id ? [cell] : null;
      for (const child of cell.cells) {
        const below = walk(child);
        if (below) return [cell, ...below];
      }
      return null;
    };
    const found = walk(this.root);
    if (!found) throw new Error(`no pane ${id} in the window`);
    return found;
  }

  height(id: string): number {
    return this.path(id).at(-1)!.height;
  }

  // `split-window -v -l rows -t target`: the new pane right after the target,
  // in its top-bottom cell, or in one made around the target.
  split(target: string, id: string, size: number): void {
    const path = this.path(target);
    const cell = path.at(-1)!;
    const parent = path.at(-2) as Split | undefined;
    const added = pane(id, size);
    cell.height -= size + 1;
    if (parent?.kind === "top-bottom") {
      parent.cells.splice(parent.cells.indexOf(cell) + 1, 0, added);
      return;
    }
    const made = rows(cell, added);
    if (parent) parent.cells.splice(parent.cells.indexOf(cell), 1, made);
    else this.root = made;
  }

  // `resize-pane -t id -y size` (tmux's `layout_resize_pane_to`).
  resize(id: string, size: number): void {
    const path = this.path(id);
    let at = path.length - 1;
    while (at > 0 && path[at - 1]!.kind !== "top-bottom") at -= 1;
    // A pane in no top-bottom cell has no row border to move.
    if (at === 0) return;
    const parent = path[at - 1] as Split;
    const row = path[at]!;
    const last = parent.cells.at(-1) === row;
    const change = last ? row.height - size : size - row.height;
    const cell = last ? parent.cells.at(-2)! : row;
    const index = parent.cells.indexOf(cell);
    let needed = change;
    while (needed !== 0) {
      const from =
        needed > 0
          ? [
              ...parent.cells.slice(index + 1),
              ...parent.cells.slice(0, index).reverse(),
            ].find((c) => room(c) > 0)
          : parent.cells
              .slice(0, index + 1)
              .reverse()
              .find((c) => room(c) > 0);
      const to = needed > 0 ? cell : parent.cells[index + 1];
      if (!from || !to) return;
      const moved = Math.min(room(from), Math.abs(needed));
      adjust(to, moved);
      adjust(from, -moved);
      needed -= Math.sign(needed) * moved;
    }
  }

  // Every pane's place, and the layout as tmux 3.8 prints `window_layout` to
  // all but a control client.
  private draw(): { places: Map<string, TiledPane>; layout: string } {
    const places = new Map<string, Omit<TiledPane, "windowLayout">>();
    const json = (cell: Cell, x: number, y: number, w: number): object => {
      const box = { w, h: cell.height, x, y };
      if (cell.kind === "pane") {
        places.set(cell.pane, {
          pane: cell.pane,
          window: this.window,
          left: x,
          top: y,
          width: w,
          height: cell.height,
          zoomed: this.zoomed,
          active: places.size === 0,
          running: true,
          floating: null,
          bottom: null,
        });
        return { t: "p", ...box, I: cell.pane };
      }
      const n = cell.cells.length;
      const each = Math.floor((w - (n - 1)) / n);
      let offset = 0;
      const c = cell.cells.map((child, i) => {
        const tile =
          cell.kind === "top-bottom"
            ? json(child, x, y + offset, w)
            : json(
                child,
                x + offset,
                y,
                i === n - 1 ? w - (each + 1) * (n - 1) : each,
              );
        offset += (cell.kind === "top-bottom" ? child.height : each) + 1;
        return tile;
      });
      return { t: cell.kind === "top-bottom" ? "v" : "h", ...box, c };
    };
    const layout = JSON.stringify({
      V: 2,
      L: json(this.root, 0, 0, this.width),
    });
    const { root: windowLayout } = readWindowLayout([this.window, layout]);
    return {
      places: new Map(
        [...places].map(([id, place]) => [id, { ...place, windowLayout }]),
      ),
      layout,
    };
  }

  panes(): Map<string, TiledPane> {
    return this.draw().places;
  }

  // A pane's `PANE_LAYOUT` row, as tmux prints it in session `$1`.
  layoutRow(id: string): string {
    const p = this.panes().get(id);
    if (!p) throw new Error(`no pane ${id} in the window`);
    return [
      p.pane,
      "$1",
      p.window,
      p.left,
      p.top,
      p.width,
      p.height,
      Number(p.zoomed),
      Number(p.active),
      1,
      "",
    ].join("|");
  }

  // The window's `WINDOW_LAYOUT` row.
  windowRow(): string {
    return `${this.window}|${this.draw().layout}`;
  }

  // What `display-message -p -t target format` prints.
  display(target: string, format: string): string {
    if (format === PANE_LAYOUT) return this.layoutRow(target);
    if (format === WINDOW_LAYOUT) {
      this.path(target);
      return this.windowRow();
    }
    throw new Error(`no fake for the format ${format}`);
  }
}

// One read of a server whose windows are these.
export const serverOf = (...windows: TmuxWindow[]): ServerGeometry => ({
  serverPid: 9,
  panes: new Map(windows.flatMap((window) => [...window.panes()])),
});
