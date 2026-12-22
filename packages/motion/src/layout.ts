import type { Clock, Reading, Vec } from "./contract.js";

export interface Region {
  readonly row: number;
  readonly cell: number;
  activate(): void;
}

export type Triangle = readonly [Vec, Vec, Vec];

export interface Bounds {
  readonly originPx: Vec;
  readonly sizePx: Vec;
  /** Nonoverlapping triangles in local CSS pixels, with positive signed area. */
  readonly triangles: readonly Triangle[];
}

// [LAW:decomposition] A retiring sheet can keep its ink and geometry
// without retaining the application, its original control or its action.
export interface Sheet extends Bounds {
  readonly ink: HTMLCanvasElement;
}

// [LAW:types-are-the-program] Membership precedes measurement. A
// clipped first admission has a key, even when it has never had a body.
export type Member<T> =
  | { readonly status: "clipped" }
  | { readonly status: "fitted"; readonly sheet: T };

export interface Placement extends Sheet {
  /** A remounted node can reuse the same key with a fresh action lifetime. */
  readonly source: string | symbol;
  readonly generation: number | null;
  readonly actionAt: (u: number, v: number) => Region | null;
}

export interface Stamp {
  readonly revision: number;
  readonly selection: string | null;
}

export type LayoutCommit<K> =
  | { readonly state: "pending" }
  | {
      readonly state: "failed";
      readonly revision: number;
      readonly error: Error;
    }
  | { readonly state: "retired"; readonly revision: number }
  | {
      readonly state: "ready";
      readonly revision: number;
      readonly selection: string;
      prepare(): ReadonlyMap<K, Member<Placement>>;
    };

// [LAW:types-are-the-program] Only a layout adapter can publish prepared
// material. A caller supplies host commits to that adapter.
export const fitted = Symbol("motion fit");
export interface Layout<K> {
  readonly root: HTMLElement;
  readonly clock: Clock;
  readonly [fitted]: Reading<LayoutCommit<K>> & { remeasure?(): void };
}

export const pixelsPerMetre = 1000;
