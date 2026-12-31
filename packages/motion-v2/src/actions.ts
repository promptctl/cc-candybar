import { attempt } from "./provision.js";
import type { Local, Reading, Reference } from "./access.js";
import type { Edit } from "./declaration.js";
import type { Outcome } from "./outcome.js";
import { completed } from "./operation.js";

// [LAW:types-are-the-program] The reference identifies an admission. A key
// names the author's command and can be reused after that admission retires.
export interface LiveAction<W extends symbol> {
  readonly key: string;
  readonly name: string;
  readonly available: boolean;
  readonly edit: (draft: Edit<W>) => undefined;
  readonly effect: string | undefined;
}
export type ActionRef<W extends symbol> = Reference<W, LiveAction<W>>;
export interface ActionWorld<W extends symbol> {
  read<T>(target: Reading<W, T>): Outcome<T>;
  edit(describe: (draft: Edit<W>) => undefined): Outcome<undefined>;
}

function availability(value: boolean) {
  if (typeof value !== "boolean")
    throw TypeError("expected action availability");
  return value;
}

function captureAction<W extends symbol>(action: LiveAction<W>): LiveAction<W> {
  const { key, name, available, edit, effect } = action;
  // Capture the callable with its authoring receiver, including class-backed actions.
  return Object.freeze({
    key,
    name,
    available: availability(available),
    edit: edit.bind(action),
    effect,
  });
}

export function installAction<W extends symbol>(
  draft: Edit<W>,
  action: LiveAction<W>,
): Local<ActionRef<W>> {
  const captured = attempt(action, () => captureAction(action));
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
  const current = world.read(target);
  if (!current.accepted) return { kind: "refused", input, outcome: current };
  const action = current.result;
  if (!action.available) return { kind: "unavailable", input };
  return perform(world, input, action.edit, action.effect, effect);
}

function perform<W extends symbol>(
  world: ActionWorld<W>,
  input: ActionInput,
  edit: (draft: Edit<W>) => undefined,
  name: string | undefined,
  effect: (name: string) => undefined,
): Activation {
  // Refuse a pending handler while its draft is still provisional.
  const accepted = world.edit((draft) => {
    attempt(edit, () => completed(edit(draft)));
  });
  if (!accepted.accepted) return { kind: "refused", input, outcome: accepted };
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
  readonly capture: (argument: A) => A;
}
export function argumentContract<A>(
  capture: (argument: A) => A,
): ArgumentContract<A> {
  return Object.freeze({ capture });
}
export interface ArgumentAction<W extends symbol, A> {
  readonly contract: ArgumentContract<A>;
  readonly name: string;
  readonly available: boolean;
  readonly effect: string | undefined;
  readonly edit: (draft: Edit<W>, argument: A) => undefined;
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
  const contract = action.contract;
  const capture = (next: ArgumentAction<W, A>) => {
    if (next.contract !== contract)
      throw Error("retire the incompatible action admission");
    const { name, available, effect, edit } = next;
    return Object.freeze({
      contract,
      name,
      available: availability(available),
      effect,
      edit: edit.bind(next),
    });
  };
  return draft.install(
    {
      id: Symbol(action.name),
      initial: attempt(action, () => capture(action)),
    },
    capture,
  );
}

export interface DisplayedAction<W extends symbol> {
  readonly activate: (
    world: ActionWorld<W>,
    effect: (name: string) => undefined,
  ) => Activation;
}
/** Capture the argument with the picture. Resolve the handler only on delivery. */
export function displayAction<W extends symbol, A>(
  world: ActionWorld<W>,
  target: ArgumentActionRef<W, A>,
  argument: A,
): DisplayedAction<W> | undefined {
  const displayed = world.read(target);
  if (!displayed.accepted) return;
  const saved = displayed.result.contract.capture(argument);
  return Object.freeze({
    activate(
      live: ActionWorld<W>,
      effect: (name: string) => undefined,
    ): Activation {
      const current = live.read(target);
      if (!current.accepted)
        return { kind: "refused", input: "pointer", outcome: current };
      const action = current.result;
      if (!action.available) return { kind: "unavailable", input: "pointer" };
      return perform(
        live,
        "pointer",
        (draft) => action.edit(draft, saved),
        action.effect,
        effect,
      );
    },
  });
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
  const { key, name, available } = current.result;
  return Object.freeze({
    key,
    name,
    available,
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
  const status = new WeakMap<ActionRef<W>, Activation>();
  function available(target: ActionRef<W>) {
    const reading = world.read(target);
    return reading.accepted && reading.result.available;
  }
  function invoke(target: ActionRef<W>, input: ActionInput) {
    const result = Object.freeze(activate(world, target, input, effect));
    status.set(target, result);
    return result;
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
    presentation(target: ActionRef<W>) {
      return actionPresentation(world, target, focus, status.get(target));
    },
  };
}
