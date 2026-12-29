import type { GrainRows, VisitRow, Emission } from "@promptctl/candymotion";

// The other producer stores independent records keyed by the supplied numbers.
export function addressed(
  rows = new Map<number, { x: number; y: number }>(),
): GrainRows {
  return {
    copy: () => addressed(new Map(rows)),
    get(id) {
      return rows.get(id);
    },
    put(id, x, y) {
      rows.set(id, { x, y });
    },
    remove(id) {
      rows.delete(id);
    },
    visit(read: VisitRow) {
      for (const [id, { x, y }] of rows) read(id, x, y);
    },
  };
}

export function emission(number: number, x: number, y = 0): Emission {
  return { number, at: { frame: "world", x, y } };
}
