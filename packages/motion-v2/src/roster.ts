import type { BodyId } from "./point-load.js";

interface Member {
  readonly key: symbol;
  readonly handle: number;
  readonly dynamic: boolean;
}

// Only a change in body membership needs a new roster. The public
// projection retains the names alone, independently of the native world.
export class Roster {
  readonly #names: Map<symbol, BodyId>;
  readonly #bodies: Map<symbol, Member>;
  readonly #handles: Map<number, symbol>;
  readonly member: (key: symbol) => BodyId | undefined;

  constructor(prior?: Roster) {
    this.#names = new Map(prior && prior.#names);
    this.#bodies = new Map(prior && prior.#bodies);
    this.#handles = new Map(prior && prior.#handles);
    this.member = this.#names.get.bind(this.#names);
  }

  get handles(): ReadonlyMap<number, symbol> {
    return this.#handles;
  }

  get(id: symbol) {
    return this.#bodies.get(id);
  }

  require(id: symbol) {
    const body = this.get(id);
    if (!body) throw RangeError("inactive body");
    return body;
  }

  add(id: symbol, body: Member) {
    if (this.#names.has(body.key)) throw Error("duplicate body");
    this.#names.set(body.key, id as BodyId);
    this.#handles.set(body.handle, id);
    this.#bodies.set(id, body);
  }

  remove(id: symbol) {
    const { handle, key } = this.require(id);
    this.#bodies.delete(id);
    this.#handles.delete(handle);
    this.#names.delete(key);
    return handle;
  }
}
