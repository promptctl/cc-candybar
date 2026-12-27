export interface CellSize {
  width: number;
  height: number;
}

// [LAW:one-source-of-truth] The one rule that sizes a bar's type from the
// terminal's cell: a line is the cell's height, and the type is the cell's
// width over the font's advance ratio.
export function sizeBar(bar: HTMLElement, cell: CellSize): void {
  bar.style.lineHeight = cell.height + "px";
  bar.style.fontSize = cell.width / 0.60205 + "px";
}
