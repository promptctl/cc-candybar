export interface CellSize {
  width: number;
  height: number;
}

// [LAW:one-source-of-truth] The one rule that sizes a bar's type from the
// terminal's cell: a line is the cell's height, and the type is the cell's
// width over JetBrains Mono’s 600-unit advance per 1000-unit em.
export function sizeBar(bar: HTMLElement, cell: CellSize): void {
  bar.style.lineHeight = cell.height + "px";
  bar.style.fontSize = cell.width / 0.6 + "px";
}
