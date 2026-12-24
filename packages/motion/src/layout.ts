import type { Clock, Reading } from "./contract.js";
import type { Bounds, Member, Touch } from "./geometry.js";

export { pixelsPerMetre, type Member, type Triangle } from "./geometry.js";

export interface Region {
  readonly row: number;
  readonly cell: number;
  activate(): void;
}

// [LAW:decomposition] A retiring sheet can keep its ink and geometry
// without retaining the application, its original control or its action.
export interface Sheet extends Bounds {
  readonly ink: HTMLCanvasElement;
}

export interface Placement extends Sheet {
  /** A remounted node can reuse the same key with a fresh action lifetime. */
  readonly source: string | symbol;
  readonly generation: number | null;
  /** The action a press on this sheet's material reaches. */
  readonly actionAt: (touch: Touch) => Region | null;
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
