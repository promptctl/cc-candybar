import type { Clock, Reading, Vec } from "./contract.js";

export interface Region {
  readonly row: number;
  readonly cell: number;
  activate(): void;
}

// [LAW:decomposition] The host resolves layout, ink and actions together.
// Only geometry crosses into the solver.
export type Triangle = readonly [Vec, Vec, Vec];

export interface Bounds {
  readonly originPx: Vec;
  readonly sizePx: Vec;
  /** Nonoverlapping triangles in local CSS pixels, with positive signed area. */
  readonly triangles: readonly Triangle[];
}

export interface Placement extends Bounds {
  /** A remounted node can reuse the same key with a fresh action lifetime. */
  readonly source?: object;
  readonly ink: HTMLCanvasElement;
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
      /** A present key with no visible area is clipped, not removed. */
      prepare(): ReadonlyMap<K, Placement | null>;
    };

// [LAW:types-are-the-program] Only a layout adapter can publish prepared
// material. A caller supplies host commits to that adapter.
export const fitted = Symbol("motion fit");
export interface Layout<K> {
  readonly root: HTMLElement;
  readonly clock: Clock;
  readonly [fitted]: Reading<LayoutCommit<K>>;
}

export const pixelsPerMetre = 1000;
