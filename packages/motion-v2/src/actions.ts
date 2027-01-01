import type { Lifetime, Local, Reading, Reference } from "./access.js";
import { useReading, type Edit } from "./declaration.js";
import type { Outcome } from "./outcome.js";
import { completed } from "./operation.js";

interface Command<W extends symbol, Args extends unknown[]> {
  readonly name: string;
  readonly available: boolean;
  readonly edit: (draft: Edit<W>, ...args: Args) => undefined;
  readonly effect: string | undefined;
}

// [LAW:types-are-the-program] The reference identifies an admission. A key
// names the author's command and can be reused after that admission retires.
export interface LiveAction<W extends symbol> extends Command<W, []> {
  readonly key: string;
}
export type ActionRef<W extends symbol> = Reference<W, LiveAction<W>>;
export interface ActionWorld<W extends symbol> {
  read<T>(target: Reading<W, T>): Outcome<T>;
  edit(describe: (draft: Edit<W>) => undefined): Outcome<undefined>;
}

function isAvailable(action: { readonly available: boolean }) {
  return action.available === true;
}

function command<W extends symbol, Args extends unknown[]>(
  action: Command<W, Args>,
): Command<W, Args> {
  const { name, available, edit, effect } = action;
  if (typeof available !== "boolean")
    throw TypeError("expected action availability");
  // Capture the callable with its authoring receiver, including class-backed actions.
  return { name, available, edit: edit.bind(action), effect };
}

function captureAction<W extends symbol>(action: LiveAction<W>): LiveAction<W> {
  return Object.freeze({ key: action.key, ...command(action) });
}

export function installAction<W extends symbol>(
  draft: Edit<W>,
  action: LiveAction<W>,
): Local<ActionRef<W>> {
  const captured = captureAction(action);
  return draft.install<LiveAction<W>>(
    { id: Symbol(captured.key), initial: captured },
    captureAction<W>,
  );
}

export type ActionInput = "keyboard" | "accessibility" | "command" | "pointer";
export type Activation =
  | { readonly kind: "invalidated"; readonly input: "pointer" }
  | { readonly kind: "unavailable"; readonly input: ActionInput }
  | {
      readonly kind: "refused";
      readonly input: ActionInput;
      readonly outcome: Extract<Outcome<unknown>, { accepted: false }>;
    }
  | {
      readonly kind: "completed";
      readonly input: ActionInput;
      readonly revision: number;
    }
  | {
      readonly kind: "effect failed";
      readonly input: ActionInput;
      readonly revision: number;
      readonly error: unknown;
    };

/** Resolve the live admission, accept its edit, then attempt its external effect once. */
export function activate<W extends symbol>(
  world: ActionWorld<W>,
  target: ActionRef<W>,
  input: ActionInput,
  effect: (name: string) => undefined,
): Activation {
  return perform(world, target, input, effect, (): [] => []);
}

const invalidated = Object.freeze({
  kind: "invalidated",
  input: "pointer",
} as const);

function perform<
  W extends symbol,
  Args extends unknown[],
  T extends Command<W, Args>,
>(
  world: ActionWorld<W>,
  target: Reading<W, T>,
  input: ActionInput,
  effect: (name: string) => undefined,
  args: () => Args,
  compatible?: (action: T) => boolean,
  active?: () => boolean,
): Activation {
  if (active && !active()) return invalidated;
  let name: string | undefined;
  let declined: Activation | undefined;
  function decline(result: Activation): never {
    declined = result;
    throw Error("command declined");
  }
  const accepted = world.edit((draft) => {
    const check = draft[useReading](target, active);
    const current = world.read(target);
    if (!current.accepted)
      decline({ kind: "refused", input, outcome: current });
    check();
    const action = current.result;
    if (compatible && !compatible(action))
      decline({
        kind: "refused",
        input,
        outcome: {
          accepted: false,
          cause: "incompatible endpoint",
          role: "argument contract",
          target,
          revision: current.revision,
        },
      });
    const available = isAvailable(action);
    check();
    if (!available) decline({ kind: "unavailable", input });
    const { edit, effect: plannedEffect } = action;
    const argument = args();
    check();
    name = plannedEffect;
    completed(Reflect.apply(edit, action, [draft, ...argument]));
  });
  if (!accepted.accepted)
    return active && !active()
      ? invalidated
      : (declined ?? { kind: "refused", input, outcome: accepted });
  if (name !== undefined) {
    try {
      completed(effect(name));
    } catch (error) {
      return {
        kind: "effect failed",
        input,
        revision: accepted.revision,
        error,
      };
    }
  }
  return { kind: "completed", input, revision: accepted.revision };
}

/** A contract identifies the argument a compatible replacement can accept. */
export interface ArgumentContract<A> {
  /** Produce an immutable value or an independent copy, including from a retained argument. */
  readonly capture: (argument: A) => A;
}
export function argumentContract<A>(
  capture: (argument: A) => A,
): ArgumentContract<A> {
  return Object.freeze({ capture });
}
export interface ArgumentAction<W extends symbol, A> extends Command<W, [A]> {
  readonly contract: ArgumentContract<A>;
}
export type ArgumentActionRef<W extends symbol, A> = Reference<
  W,
  ArgumentAction<W, A>
>;

/** Changing contracts requires retiring this admission and installing another. */
export function installArgumentAction<W extends symbol, A>(
  draft: Edit<W>,
  action: ArgumentAction<W, A>,
): Local<ArgumentActionRef<W, A>> {
  const initial = Object.freeze({
    contract: action.contract,
    ...command(action),
  });
  const original = initial.contract;
  const capture = (next: ArgumentAction<W, A>) => {
    const contract = next.contract;
    if (contract !== original)
      throw Error("retire the incompatible action admission");
    return Object.freeze({ contract, ...command(next) });
  };
  return draft.install<ArgumentAction<W, A>>(
    { id: Symbol(initial.name), initial },
    capture,
  );
}

type Invoke<W extends symbol> = (
  world: ActionWorld<W>,
  effect: (name: string) => undefined,
) => Activation;
const commandAdmission = Symbol.for("@promptctl/candymotion/command-admission");
const selectedAction = Symbol.for("@promptctl/candymotion/selected-action");
const displayedAction = Symbol.for("@promptctl/candymotion/displayed-action");
const deliverAction = Symbol.for(
  "@promptctl/candymotion/deliver-displayed-action",
);
type Deliver<W extends symbol> = (
  world: ActionWorld<W>,
  effect: (name: string) => undefined,
  active?: () => boolean,
) => Activation;

// [LAW:types-are-the-program] A displayed command is issued for one
// admission. A general callback can choose a different target on delivery.
class CapturedAction<W extends symbol> {
  declare private readonly issued: void;
  declare readonly [displayedAction]: true;
  declare readonly [commandAdmission]: Lifetime<W>;
  declare readonly [deliverAction]: Deliver<W>;
  readonly activate: Invoke<W>;

  constructor(target: Lifetime<W>, deliver: Deliver<W>) {
    Object.defineProperty(this, displayedAction, { value: true });
    Object.defineProperty(this, commandAdmission, { value: target });
    Object.defineProperty(this, deliverAction, { value: deliver });
    this.activate = (world, effect) => deliver(world, effect);
    Object.freeze(this);
  }
}

class SelectedAction<W extends symbol> {
  declare private readonly issued: void;
  declare readonly [selectedAction]: Lifetime<W>;

  constructor(
    target: Lifetime<W>,
    readonly activate: Invoke<W>,
  ) {
    Object.defineProperty(this, selectedAction, { value: target });
    Object.freeze(this);
  }
}

export type DisplayedAction<W extends symbol> = CapturedAction<W>;
export type PickedAction<W extends symbol> = SelectedAction<W>;

function isObject(value: unknown): value is object {
  return typeof value === "object" && value !== null;
}

export function pickedAction<W extends symbol>(
  action: DisplayedAction<W>,
  active: () => boolean,
): PickedAction<W> {
  return new SelectedAction(action[commandAdmission], (world, effect) =>
    action[deliverAction](world, effect, active),
  );
}

export function isDisplayedAction(action: unknown): boolean {
  if (!isObject(action)) return false;
  const captured = action as Partial<DisplayedAction<symbol>>;
  return (
    captured[displayedAction] === true &&
    isObject(captured[commandAdmission]) &&
    typeof captured[deliverAction] === "function"
  );
}

/** Bind a no-argument command to the admission used to produce a picture. */
export function displayCommand<W extends symbol>(
  world: ActionWorld<W>,
  target: ActionRef<W>,
): DisplayedAction<W> | undefined {
  if (!world.read(target).accepted) return;
  return new CapturedAction(target, (live, effect, active) =>
    perform(live, target, "pointer", effect, (): [] => [], undefined, active),
  );
}

/** Capture the argument with the picture. Resolve the handler only on delivery. */
export function displayAction<W extends symbol, A>(
  world: ActionWorld<W>,
  target: ArgumentActionRef<W, A>,
  argument: A,
): DisplayedAction<W> | undefined {
  const displayed = world.read(target);
  if (!displayed.accepted) return;
  const { contract } = displayed.result;
  const capture = contract.capture.bind(contract);
  const saved = capture(argument);
  return new CapturedAction<W>(target, (live, effect, active) =>
    perform(
      live,
      target,
      "pointer",
      effect,
      (): [A] => [capture(saved)],
      (current) => current.contract === contract,
      active,
    ),
  );
}

export interface ActionPresentation {
  readonly key: string;
  readonly name: string;
  readonly available: boolean;
  readonly focused: boolean;
  readonly status: Activation | undefined;
}
/** Project the current command for any number of visual patches or no picture. */
export function actionPresentation<W extends symbol>(
  world: ActionWorld<W>,
  target: ActionRef<W>,
  focus: ActionRef<W> | undefined,
  status?: Activation,
): ActionPresentation | undefined {
  const current = world.read(target);
  if (!current.accepted) return undefined;
  const { key, name } = current.result;
  return Object.freeze({
    key,
    name,
    available: isAvailable(current.result),
    focused: focus === target,
    status,
  });
}

/** Host input is independent of the number of patches used to paint a command. */
export function actionHost<W extends symbol>(
  world: ActionWorld<W>,
  effect: (name: string) => undefined,
) {
  let focus: ActionRef<W> | undefined;
  const status = new WeakMap<Lifetime<W>, Activation>();
  function available(target: ActionRef<W>) {
    const reading = world.read(target);
    return reading.accepted && isAvailable(reading.result);
  }
  function remember(target: Lifetime<W>, result: Activation) {
    Object.freeze(result);
    if (result.kind !== "invalidated") status.set(target, result);
    return result;
  }
  function invoke(target: ActionRef<W>, input: ActionInput) {
    return remember(target, activate(world, target, input, effect));
  }
  return {
    focus(target: ActionRef<W> | undefined) {
      if (target && !available(target)) return false;
      focus = target;
      return true;
    },
    key(key: string, order: ReadonlyArray<ActionRef<W>>) {
      if (key === "Tab") {
        const candidates = order.filter(available);
        const index = focus ? candidates.indexOf(focus) : -1;
        focus = candidates.length
          ? candidates[(index + 1) % candidates.length]
          : undefined;
        return undefined;
      }
      if ((key === "Enter" || key === " ") && focus)
        return invoke(focus, "keyboard");
      return undefined;
    },
    accessibility(target: ActionRef<W>) {
      return invoke(target, "accessibility");
    },
    command(target: ActionRef<W>) {
      return invoke(target, "command");
    },
    pointer(press: PickedAction<W>): Activation {
      // [LAW:parse-dont-validate] A pick can come from another package copy.
      // Resolve its status key before allowing any command or effect to run.
      if (!isObject(press)) return invalidated;
      const target = press[selectedAction];
      if (!isObject(target)) return invalidated;
      const deliver = press.activate;
      if (typeof deliver !== "function") return invalidated;
      return remember(target, deliver(world, effect));
    },
    presentation(target: ActionRef<W>) {
      return actionPresentation(world, target, focus, status.get(target));
    },
  };
}
