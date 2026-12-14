import type { PaneGeometry } from "../../src/tmux-layout";

// One window's column of tiled panes, top to bottom, one border row between
// each two, as tmux 3.8 moves rows (probed on a private server): a resized
// pane's rows go to or come from the next pane in its column, or the previous
// one when it is last, and a removed pane's rows (its border's too) go the
// same way. So a resize of a strip with a pane tiled below it takes that
// pane's rows, and a resize of Claude's pane moves only the border it shares
// with the strip.
export class TmuxColumn {
  private readonly panes: Array<{ pane: string; height: number }>;
  // Whether the window is zoomed, which every pane's row reports.
  zoomed = false;

  constructor(
    panes: ReadonlyArray<readonly [string, number]>,
    readonly window = "@1",
    readonly width = 80,
  ) {
    this.panes = panes.map(([pane, height]) => ({ pane, height }));
  }

  private at(pane: string): number {
    const index = this.panes.findIndex((p) => p.pane === pane);
    if (index < 0) throw new Error(`no pane ${pane} in the column`);
    return index;
  }

  // The pane that gives or takes a change to the pane at `index`.
  private neighbour(index: number) {
    const next = this.panes[index + 1] ?? this.panes[index - 1];
    if (!next) throw new Error("a pane alone in its column has no neighbour");
    return next;
  }

  height(pane: string): number {
    return this.panes[this.at(pane)]!.height;
  }

  // `split-window -v -l rows -t target`: the new pane right after the target.
  split(target: string, pane: string, rows: number): void {
    const index = this.at(target);
    this.panes[index]!.height -= rows + 1;
    this.panes.splice(index + 1, 0, { pane, height: rows });
  }

  // `resize-pane -t pane -y rows`.
  resize(pane: string, rows: number): void {
    const index = this.at(pane);
    const neighbour = this.neighbour(index);
    neighbour.height -= rows - this.panes[index]!.height;
    this.panes[index]!.height = rows;
  }

  // `kill-pane -t pane`.
  kill(pane: string): void {
    const index = this.at(pane);
    this.neighbour(index).height += this.panes[index]!.height + 1;
    this.panes.splice(index, 1);
  }

  geometry(): Map<string, PaneGeometry> {
    let top = 0;
    return new Map(
      this.panes.map(({ pane, height }) => {
        const place: PaneGeometry = {
          pane,
          window: this.window,
          left: 0,
          top,
          width: this.width,
          height,
          zoomed: this.zoomed,
          active: top === 0,
          running: true,
          floating: null,
        };
        top += height + 1;
        return [pane, place];
      }),
    );
  }

  // The rows the column spans, its panes' and the borders between them.
  rows(): number {
    return (
      this.panes.reduce((sum, { height }) => sum + height, 0) +
      this.panes.length -
      1
    );
  }

  // The window's `#{window_layout}` in tmux's checksummed compact form.
  windowLayout(): string {
    const tiles = [...this.geometry().values()].map(
      (p) => `${p.width}x${p.height},${p.left},${p.top},${p.pane.slice(1)}`,
    );
    return tiles.length === 1
      ? `b25e,${tiles[0]}`
      : `b25e,${this.width}x${this.rows()},0,0[${tiles.join(",")}]`;
  }

  // A pane's `PANE_LAYOUT` row, as `list-panes` prints it in session `$1`.
  layoutRow(pane: string): string {
    const p = this.geometry().get(pane)!;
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
}
