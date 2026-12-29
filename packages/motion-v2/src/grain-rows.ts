// [LAW:locality-or-seam] The provider owns addressing and compaction. Its
// copy is independently writable. A visitor consumes world metres in place.
export type VisitRow = (number: number, x: number, y: number) => void;
// Unlike a contextually ignored void result, this also excludes promises.
// Existing synchronous methods can keep their inferred void signature.
type Complete = void | undefined;
export interface GrainRows {
  copy(): GrainRows;
  // A packed provider may fill the optional scratch pair. The returned
  // coordinates are read before any subsequent row access.
  get(
    name: number,
    into?: { x: number; y: number },
  ): { readonly x: number; readonly y: number } | undefined;
  visit(read: VisitRow): Complete;
  put(name: number, x: number, y: number): Complete;
  remove(name: number): Complete;
}

// A sparse update copies only the blocks it writes. Membership edits
// additionally need an independent order. Both sides of a fork can change.
const capacity = 32;
interface Order {
  slots: Map<number, number>;
  names: number[];
}
interface Block {
  shared: boolean;
  data: Float64Array;
}
const page = (slot: number) => Math.floor(slot / capacity);
const start = (slot: number) => 2 * (slot % capacity);

export class PackedGrains implements GrainRows {
  #order: Order;
  #sharedOrder = false;
  readonly #blocks: Block[] = [];

  constructor(prior?: PackedGrains) {
    if (!prior) {
      this.#order = { slots: new Map(), names: [] };
      return;
    }
    this.#order = prior.#order;
    this.#sharedOrder = prior.#sharedOrder = true;
    for (const block of prior.#blocks) {
      block.shared = true;
      this.#blocks.push(block);
    }
  }
  copy() {
    return new PackedGrains(this);
  }
  #reorder() {
    if (this.#sharedOrder) {
      const { slots, names } = this.#order;
      this.#order = { slots: new Map(slots), names: names.slice() };
      this.#sharedOrder = false;
    }
    return this.#order;
  }
  #write(slot: number) {
    const i = page(slot),
      block = this.#blocks[i];
    if (block && !block.shared) return block.data;
    const data = block ? block.data.slice() : new Float64Array(2 * capacity);
    this.#blocks[i] = { data, shared: false };
    return data;
  }
  get size() {
    return this.#order.names.length;
  }
  get(name: number, into?: { x: number; y: number }) {
    const slot = this.#order.slots.get(name);
    if (slot === undefined) return undefined;
    const { data } = this.#blocks[page(slot)]!,
      i = start(slot);
    const point = into ?? { x: 0, y: 0 };
    point.x = data[i]!;
    point.y = data[i + 1]!;
    return point;
  }
  visit(read: VisitRow) {
    const { names } = this.#order;
    let slot = 0;
    for (const { data } of this.#blocks) {
      for (let i = 0; i < data.length && slot < names.length; i += 2) {
        read(names[slot++]!, data[i]!, data[i + 1]!);
      }
    }
  }
  put(name: number, x: number, y: number) {
    let slot = this.#order.slots.get(name);
    if (slot === undefined) {
      const { slots, names } = this.#reorder();
      slot = names.length;
      slots.set(name, slot);
      names.push(name);
    }
    const data = this.#write(slot),
      i = start(slot);
    data[i] = x;
    data[i + 1] = y;
  }
  remove(name: number) {
    const slot = this.#order.slots.get(name);
    if (slot === undefined) throw Error("inactive grain");
    const { slots, names } = this.#reorder();
    const moved = names.pop()!,
      tail = names.length;
    slots.delete(name);
    if (slot !== tail) {
      const source = this.#blocks[page(tail)]!.data,
        i = start(tail);
      this.#write(slot).set(source.subarray(i, i + 2), start(slot));
      slots.set(moved, slot);
      names[slot] = moved;
    }
    if (tail % capacity === 0) this.#blocks.pop();
  }
}
