import { MotionError, type Stop } from "./contract.js";
import type { Installation, Replacement, Rule } from "./rules.js";
import { requireStrike, type ControlPoint, type Impulse } from "./values.js";

interface Strike<K> {
  readonly key: K;
  readonly point: ControlPoint;
  readonly impulse: Impulse;
}

// [LAW:types-are-the-program] Only the constructors below produce operations.
// A receipt identifies an accepted edit without holding on to its world.
const operation = Symbol("physical operation");
const receipt = Symbol("accepted edit");
export interface Operation<K> {
  readonly [operation]: Replacement<K> | Strike<K>;
}
export interface Edit {
  readonly [receipt]: true;
}

export function identify(): Edit {
  return { [receipt]: true };
}

export function replace<K>(
  installation: Installation<K>,
  ...rules: Array<Rule<NoInfer<K>>>
): Operation<K> {
  return { [operation]: { installation, rules } };
}

export function strike<K extends string>(
  key: K,
  point: ControlPoint,
  impulse: Impulse,
): Operation<K> {
  requireStrike(point, impulse);
  return { [operation]: { key, point, impulse } };
}

export function edit<K>(operations: ReadonlyArray<Operation<K>>) {
  const changes: Array<Replacement<K>> = [];
  const strikes: Array<Strike<K>> = [];
  for (const item of operations) {
    const value = item?.[operation];
    if (!value) throw new MotionError("Expected a motion operation");
    if ("installation" in value) changes.push(value);
    else strikes.push(value);
  }
  return { changes, strikes };
}

export interface Recording {
  undo(edit: Edit): void;
  redo(edit: Edit): void;
  retain(edit: Edit): Stop;
  dispose(): void;
}

export class HistoryConflict extends MotionError {
  constructor(
    readonly dependent: Edit,
    readonly target: string,
    cause: unknown,
  ) {
    super(`Cannot replay the input for ${target}`, { cause });
  }
}

const saved = Symbol("checkpoint");
export interface Checkpoint<K> {
  readonly [saved]: (key: K) => K;
  dispose(): void;
}

export function checkpointHandle<K>(
  release: (point: Checkpoint<K>) => void,
): Checkpoint<K> {
  const handle: Checkpoint<K> = {
    [saved]: (key) => key,
    dispose: () => release(handle),
  };
  return handle;
}

export interface Editor<K> {
  commit(first: Operation<K>, ...rest: Array<Operation<K>>): Edit;
  record(options: { seconds: number }): Recording;
  checkpoint(): Checkpoint<K>;
  restore(checkpoint: Checkpoint<K>): void;
}
