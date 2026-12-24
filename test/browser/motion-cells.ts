import { ColorDepth, FlexStrip, RichText } from "@promptctl/rich-js";
import { signal } from "../../packages/motion/src/contract";
import { cut, type Cut } from "../../packages/motion/src/geometry";
import { fitted, type Placement } from "../../packages/motion/src/layout";
import { rich } from "../../packages/motion/src/rich";
import { handClock } from "./runner";

function check(ok: unknown, message: string): asserts ok {
  if (!ok) throw Error(message);
}

function fitStrip(columns: number, cellWidth: number): Placement {
  const root = document.body.appendChild(document.createElement("div"));
  try {
    const layout = rich(
      root,
      signal({
        state: "ready" as const,
        revision: 1,
        selection: "cells",
        fit: FlexStrip.fit(
          [{ key: "job" as const, content: new RichText("x".repeat(columns), { end: "", style: "#ffffff on #1546c6" }) }],
          { maxWidth: columns, colorSystem: ColorDepth.TRUECOLOR },
        ),
        geometry: { originPx: [0, 0], cellPx: [cellWidth, 20] },
        action: () => ({ generation: 1, activate() {} }),
      }),
      handClock(0).clock,
    );
    const ready = layout[fitted].get();
    check(ready.state === "ready", "Expected a ready fit");
    const member = ready.prepare().get("job");
    check(member?.status === "fitted", "Expected fitted material");
    return member.sheet;
  } finally {
    root.remove();
  }
}

function cell(sheet: Placement, at: number, piece: Cut) {
  return sheet.actionAt({ uv: [at, 0.5], face: piece.faces[0]!, piece: piece.interval })?.cell;
}

// [LAW:behavior-not-structure] A cut on a cell boundary leaves the cell
// right of it to the right piece and the cell left of it to the left, at
// the very edge the cut's own geometry produces. In each case fraction ×
// columns rounds off the boundary, or the cut's pixel x does. Chrome's ray
// reaches an exact cut edge only where float32 rounding puts it there, so
// the RichJS binding receives the touch that would win the hit directly.
export function cutCells() {
  for (const [columns, cellWidth, fraction, boundary] of [
    [10, 7.8, 0.7, 7],
    [25, 10, 0.28, 7],
    [25, 4, 0.56, 14],
    [22, 5, 15 / 22, 15],
    [50, 8.4, 0.58, 29],
    [35, 3.2, 29 / 35, 29],
  ] as const) {
    const name = columns + " cells of " + cellWidth + " px cut at " + fraction;
    const sheet = fitStrip(columns, cellWidth);
    const [left, right] = cut(sheet, [fraction]);
    const edge = fraction * sheet.sizePx[0];
    check(right!.triangles.some((t) => t.some(([x]) => x === edge)), name + ": the cut moved its edge");
    const found = [
      cell(sheet, fraction, right!),
      cell(sheet, fraction, left!),
      cell(sheet, fraction + 0.5 / columns, right!),
      cell(sheet, fraction - 0.5 / columns, left!),
      cell(sheet, 0, left!),
      cell(sheet, 1, right!),
    ];
    const expected = [boundary, boundary - 1, boundary, boundary - 1, 0, columns - 1];
    check(found.join() === expected.join(), name + ": expected cells " + expected + ", found " + found);
  }
  // A cut through a cell leaves part of that cell to each piece.
  const sheet = fitStrip(10, 10);
  const [left, right] = cut(sheet, [0.65]);
  const found = [cell(sheet, 0.65, left!), cell(sheet, 0.65, right!), cell(sheet, 0.7, right!)];
  check(found.join() === "6,6,7", "A cut through a cell gave cells " + found);
}
