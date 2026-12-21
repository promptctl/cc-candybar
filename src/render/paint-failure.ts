// [LAW:types-are-the-program] Keep the zero-based coordinates the painter
// has and only the measurements needed to explain each failure.
interface Count {
  readonly expected: number;
  readonly found: number;
}
interface Location {
  readonly row: number;
}

export type Unmeasured =
  | ({ readonly why: "row-count" } & Count)
  | ({ readonly why: "row-text" } & Location)
  | ({ readonly why: "short-row"; readonly column: number } & Location);

export type PaintFailure =
  | Unmeasured
  | ({ readonly why: "reordered" | "missing-row" } & Location)
  | ({ readonly why: "run-count" | "glyph-count" } & Location & Count)
  | ({
      readonly why: "missing-text" | "glyph-text";
      readonly slot: number;
    } & Location)
  | ({
      readonly why: "zero-width" | "alignment";
      readonly column: number;
    } & Location)
  | { readonly why: "no-css-canvas" | "no-context" | "refused" };

function count({ expected, found }: Count, unit: string) {
  return `expected ${expected} ${unit}${expected === 1 ? "" : "s"}, found ${found}`;
}

// [LAW:single-enforcer] People count rows, slots and columns from one.
export function describeFailure(failure: PaintFailure): string {
  if (!("row" in failure)) {
    switch (failure.why) {
      case "row-count":
        return `Rows: expected ${failure.expected}, found ${failure.found}`;
      case "no-css-canvas":
        return "CSS canvas unavailable";
      case "no-context":
        return "Canvas context unavailable";
      case "refused":
        return "Frame no longer fits";
    }
  }
  const row = `Row ${failure.row + 1}: `;
  switch (failure.why) {
    case "row-text":
      return row + "text mismatch";
    case "short-row":
      return row + `missing text at column ${failure.column + 1}`;
    case "reordered":
      return row + "bidirectional text requires browser layout";
    case "missing-row":
      return row + "missing row element";
    case "run-count":
      return row + count(failure, "run");
    case "glyph-count":
      return row + count(failure, "glyph");
    case "missing-text":
      return row + `missing text in slot ${failure.slot + 1}`;
    case "glyph-text":
      return row + `glyph mismatch in slot ${failure.slot + 1}`;
    case "zero-width":
      return row + `zero width at column ${failure.column + 1}`;
    case "alignment":
      return row + `misaligned column ${failure.column + 1}`;
  }
}

export interface PaintWarning {
  readonly why: PaintFailure["why"];
  readonly line: string;
}

// [LAW:no-silent-failure] Report each cause once per panel, even as the
// affected row or glyph count changes on every animation frame.
export function paintWarnings(warn: (warning: PaintWarning) => void) {
  const seen = new Set<PaintFailure["why"]>();
  return (failure: PaintFailure) => {
    if (seen.has(failure.why)) return;
    seen.add(failure.why);
    warn({
      why: failure.why,
      line: `Canvas paint failed. ${describeFailure(failure)}`,
    });
  };
}
