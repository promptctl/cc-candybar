import type { GrainRows, VisitRow } from "@promptctl/candymotion";
import { check } from "./measure.js";

export interface RowWork {
  copies: number;
  copiedBytes: number;
  allocations: number;
  reads: number;
  visits: number;
  writes: number;
  movedRows: number;
}
export const rowWork = (): RowWork => ({
  copies: 0,
  copiedBytes: 0,
  allocations: 0,
  reads: 0,
  visits: 0,
  writes: 0,
  movedRows: 0,
});

// [LAW:locality-or-seam] Grains own lifetimes; this provider owns only slots and coordinates.
export class Columns implements GrainRows {
  private index = new Map<number, number>();
  private numbers: number[] = [];
  private x: Float64Array;
  private y: Float64Array;

  constructor(
    private readonly work: RowWork,
    private readonly capacity: number,
  ) {
    this.x = new Float64Array(capacity);
    this.y = new Float64Array(capacity);
    work.allocations += 2;
  }

  copy() {
    const clone = new Columns(this.work, this.capacity);
    clone.numbers = this.numbers.slice();
    clone.index = new Map(this.index);
    const count = this.numbers.length;
    clone.x.set(this.x.subarray(0, count));
    clone.y.set(this.y.subarray(0, count));
    this.work.copies++;
    this.work.copiedBytes += 16 * count;
    return clone;
  }

  get(number: number, into = { x: 0, y: 0 }) {
    this.work.reads++;
    const slot = this.index.get(number);
    if (slot === undefined) return undefined;
    into.x = this.x[slot]!;
    into.y = this.y[slot]!;
    return into;
  }

  visit(read: VisitRow) {
    for (const [slot, number] of this.numbers.entries()) {
      this.work.visits++;
      read(number, this.x[slot]!, this.y[slot]!);
    }
  }

  put(number: number, x: number, y: number) {
    const slot = this.index.get(number) ?? this.numbers.length;
    check(slot < this.capacity, "study row capacity exceeded");
    if (slot === this.numbers.length) {
      this.numbers.push(number);
      this.index.set(number, slot);
    }
    this.x[slot] = x;
    this.y[slot] = y;
    this.work.writes++;
  }

  remove(number: number) {
    const slot = this.index.get(number);
    check(slot !== undefined, "cannot compact an absent row");
    const last = this.numbers.length - 1;
    const moved = this.numbers.pop()!;
    this.index.delete(number);
    if (slot !== last) {
      this.x[slot] = this.x[last]!;
      this.y[slot] = this.y[last]!;
      this.numbers[slot] = moved;
      this.index.set(moved, slot);
      this.work.movedRows++;
    }
  }
}
