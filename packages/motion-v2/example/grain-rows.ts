import type {
  GrainId,
  GrainRows,
  VisitGrain,
  Emission,
} from "@promptctl/candymotion";

// The other producer stores independent records keyed by the actual grain.
export function addressed<P extends symbol>(
  rows = new Map<GrainId<P>, { x: number; y: number }>(),
): GrainRows<P> {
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
    visit(read: VisitGrain<P>) {
      for (const [id, { x, y }] of rows) read(id, x, y);
    },
  };
}

export function emission(number: number, x: number, y = 0): Emission {
  return { number, at: { frame: "world", x, y } };
}
