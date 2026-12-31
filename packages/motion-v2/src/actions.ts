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

function captureAction<W extends symbol>(action: LiveAction<W>): LiveAction<W> {
  const { key, name, available, edit, effect } = action;
  // Capture the callable with its authoring receiver, including class-backed actions.
  return Object.freeze({
    key,
    name,
    available,
    edit: edit.bind(action),
    effect,
  });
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

export type ActionInput = "keyboard" | "accessibility" | "command";
export type Activation =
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
  const accepted = world.edit(action.edit);
  if (!accepted.accepted) return { kind: "refused", input, outcome: accepted };
  if (action.effect !== undefined) {
    try {
      completed(effect(action.effect));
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
