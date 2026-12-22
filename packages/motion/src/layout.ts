import type { Action, Clock, Reading, Vec } from "./contract.js";

export interface Region {
  readonly cell: number;
  readonly action: Action;
}

// [LAW:decomposition] The host resolves layout, ink and actions together.
// Only geometry crosses into the solver.
export interface Bounds {
  readonly originPx: Vec;
  readonly sizePx: Vec;
}

export interface Placement<K> extends Bounds {
  readonly key: K;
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
      prepare(): Placement<K>;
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
