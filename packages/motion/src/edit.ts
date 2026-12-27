import { MotionError, type Observation } from "./contract.js";
import {
  isPopulation,
  pressOf,
  type Shatter,
  type Installation,
  type Population,
  type Replacement,
  type Rule,
} from "./rules.js";
import {
  admit,
  depositOptionsSchema,
  depositSamplesSchema,
  heatSchema,
  requireStrike,
  transferSchema,
  type ControlPoint,
  type DepositConfig,
  type DepositOptions,
  type DepositSample,
  type DepositSampleInput,
  type HeatEdit,
  type HeatOptions,
  type Impulse,
  type Press,
  type Transfer,
  type TransferOptions,
} from "./values.js";

export interface Strike<K> {
  readonly kind: "strike";
  readonly key: K;
  readonly point: ControlPoint;
  readonly impulse: Impulse;
}

export interface Supply<K> {
  readonly kind: "supply";
  readonly key: K;
  readonly flow: Transfer;
}

export interface HeatCommand<K> {
  readonly kind: "heat";
  readonly key: K;
  readonly edit: HeatEdit;
}

export interface DepositCommand {
  readonly kind: "deposit";
  readonly population: Population;
  readonly samples: readonly DepositSample[];
  readonly options: DepositConfig;
}

interface QueuedExit {
  readonly kind: "afterAssembly";
  readonly press: Press;
}

export type PhysicalAction<K> =
  | QueuedExit
  | Strike<K>
  | (Supply<K> & { readonly admission: symbol })
  | HeatCommand<K>
  | DepositCommand;

// [LAW:types-are-the-program] Only the constructors below produce operations.
const operation = Symbol("physical operation");
export interface Operation<K> {
  readonly [operation]:
    | Replacement<K>
    | QueuedExit
    | Strike<K>
    | Supply<K>
    | HeatCommand<K>
    | DepositCommand;
}
/** Retire this selection as soon as its requested material is seated. */
export function afterAssembly(exit: Shatter): Operation<never> {
  return { [operation]: { kind: "afterAssembly", press: pressOf(exit) } };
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
  return { [operation]: { kind: "strike", key, point, impulse } };
}

export function transfer<K extends string>(
  key: K,
  options: TransferOptions,
): Operation<K> {
  return {
    [operation]: {
      kind: "supply",
      key,
      flow: admit(transferSchema, options, "Transfer"),
    },
  };
}

export function heat<K extends string>(
  key: K,
  options: HeatOptions,
): Operation<K> {
  if (typeof key !== "string")
    throw new MotionError("Heat requires a placement key");
  return {
    [operation]: {
      kind: "heat",
      key,
      edit: admit(heatSchema, options, `${key}.heat`),
    },
  };
}

export function deposit(
  into: Population,
  items: readonly DepositSampleInput[],
  options: DepositOptions = {},
): Operation<never> {
  return { [operation]: emission(into, items, options) };
}
export function emission(
  into: Population,
  items: readonly DepositSampleInput[],
  options: DepositOptions = {},
) {
  if (!isPopulation(into))
    throw new MotionError("Deposit requires a population rule handle");
  return {
    kind: "deposit" as const,
    population: into,
    samples: admit(depositSamplesSchema, items, "Deposit.samples"),
    options: admit(depositOptionsSchema, options, "Deposit"),
  };
}

export function edit<K>(operations: ReadonlyArray<Operation<K>>) {
  const changes: Array<Replacement<K>> = [];
  const actions: Array<PhysicalAction<K>> = [];
  for (const item of operations) {
    const value = item?.[operation];
    if (!value) throw new MotionError("Expected a motion operation");
    if ("installation" in value) changes.push(value);
    else if (value.kind === "supply")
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
