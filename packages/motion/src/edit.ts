import { MotionError, type Observation } from "./contract.js";
import type { Installation, Replacement, Rule } from "./rules.js";
import {
  admit,
  requireStrike,
  transferSchema,
  type ControlPoint,
  type Impulse,
  type Transfer,
  type TransferOptions,
} from "./values.js";

interface Strike<K> {
  readonly key: K;
  readonly point: ControlPoint;
  readonly impulse: Impulse;
}

interface Supply<K> {
  readonly key: K;
  readonly flow: Transfer;
}

// [LAW:types-are-the-program] Only the constructors below produce operations.
const operation = Symbol("physical operation");
export interface Operation<K> {
  readonly [operation]: Replacement<K> | Strike<K> | Supply<K>;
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

export function transfer<K extends string>(
  key: K,
  options: TransferOptions,
): Operation<K> {
  return {
    [operation]: { key, flow: admit(transferSchema, options, "Transfer") },
  };
}

export function edit<K>(operations: ReadonlyArray<Operation<K>>) {
  const changes: Array<Replacement<K>> = [];
  const actions: Array<Strike<K> | (Supply<K> & { admission: symbol })> = [];
  for (const item of operations) {
    const value = item?.[operation];
    if (!value) throw new MotionError("Expected a motion operation");
    if ("installation" in value) changes.push(value);
    else if ("flow" in value)
      actions.push({ ...value, admission: Symbol("transfer") });
    else actions.push(value);
  }
  return { changes, actions };
}

export interface Recording {
  readonly canUndo: boolean;
  readonly canRedo: boolean;
  undo(): void;
  redo(): void;
  dispose(): void;
}

export interface Fork<K> {
  commit(first: Operation<K>, ...rest: Array<Operation<K>>): void;
  advance(seconds: number): Observation<K>;
  dispose(): void;
}

const saved = Symbol("checkpoint");
export interface Checkpoint<K> {
  readonly [saved]: (key: K) => K;
  fork(): Fork<K>;
  dispose(): void;
}

export function checkpointHandle<K>(
  open: (point: Checkpoint<K>) => Fork<K>,
  release: (point: Checkpoint<K>) => void,
): Checkpoint<K> {
  const handle: Checkpoint<K> = {
    [saved]: (key) => key,
    fork: () => open(handle),
    dispose: () => release(handle),
  };
  return handle;
}

export interface Editor<K> {
  commit(first: Operation<K>, ...rest: Array<Operation<K>>): void;
  record(options: {
    /** Maximum number of commit boundaries across both directions. */
    limit: number;
    /** Total serialized Rapier bytes retained. Defaults to 8 MiB. */
    maxBytes?: number;
  }): Recording;
  checkpoint(): Checkpoint<K>;
  restore(checkpoint: Checkpoint<K>): void;
}
