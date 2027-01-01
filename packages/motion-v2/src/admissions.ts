// A name may be reused. Reads and retirements address only the issued
// lifetime. Copy the two directions together when membership changes.
export class Admissions<Key, Id extends symbol, Value> {
  readonly #names: Map<Key, Id>;
  readonly #live: Map<symbol, Value>;
  readonly member: (name: Key) => Id | undefined;
  readonly has = (id: symbol) => this.#live.has(id);

  constructor(
    private readonly name: (value: Value) => Key,
    prior?: Admissions<Key, Id, Value>,
  ) {
    this.#names = new Map(prior && prior.#names);
    this.#live = new Map(prior && prior.#live);
    this.member = this.#names.get.bind(this.#names);
  }
  get size() {
    return this.#live.size;
  }
  copy() {
    return new Admissions(this.name, this);
  }
  entries(): IterableIterator<[Id, Value]> {
    return this.#live.entries() as IterableIterator<[Id, Value]>;
  }
  add(value: Value) {
    const key = this.name(value);
    if (this.#names.has(key)) throw Error("occupied member name");
    const id = Symbol("member") as Id;
    this.#names.set(key, id);
    this.#live.set(id, value);
    return id;
  }
  get(id: symbol) {
    return this.#live.get(id);
  }
  require(id: symbol) {
    const value = this.get(id);
    if (value === undefined) throw RangeError("inactive member");
    return value;
  }
  remove(id: symbol) {
    const value = this.require(id);
    this.#live.delete(id);
    this.#names.delete(this.name(value));
    return value;
  }
}
