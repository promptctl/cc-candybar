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

export function describeFailure(failure: Unmeasured): string {
  switch (failure.why) {
    case "row-count":
      return `Rows: expected ${failure.expected}, found ${failure.found}`;
    case "row-text":
      return `Row ${failure.row + 1}: text mismatch`;
    case "short-row":
      return `Row ${failure.row + 1}: missing text at column ${failure.column + 1}`;
  }
}

export function motionFailure(error: unknown) {
  return {
    why: "motion" as const,
    line: `Motion could not present the panel. ${String(error)}`,
  };
}
export type PaintWarning = ReturnType<typeof motionFailure>;
