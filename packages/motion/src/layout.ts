import type { Action, Clock, Reading, Vec } from "./contract.js";

// [LAW:decomposition] The host resolves layout, ink and actions together. The
// world sees only a drawing and a target, independent of who measured them.
export interface Placement<K> {
  readonly key: K;
  readonly originPx: Vec;
  readonly sizePx: Vec;
  readonly ink: HTMLCanvasElement;
  readonly generation: number | null;
  readonly actionAt: (u: number, v: number) => Action | null;
}

export interface Stamp {
  revision: number;
  selection: string | null;
}
export type Commit<T> =
  | { state: "pending" }
  | { state: "failed"; revision: number; error: Error }
  | (Stamp & { state: "ready" } & T);

export type LayoutCommit<K> = Commit<{ prepare(): Placement<K> | null }>;

export interface Layout<K> {
  readonly root: HTMLElement;
  readonly clock: Clock;
  readonly commits: Reading<LayoutCommit<K>>;
}

export const pixelsPerMetre = 1000;
