import {
  actionHost,
  argumentContract,
  installArgumentAction,
  displayAction,
  createWorld,
  installAction,
  type LiveAction,
  type Edit,
} from "@promptctl/candymotion";
import { result } from "./result.js";

function check(value: unknown, message: string): asserts value {
  if (!value) throw Error(message);
}
const scope = Symbol("action study");
const world = createWorld(scope);
const counter = result(world.install({ id: Symbol(), initial: 0 }));
const command = (
  value: number,
  available = true,
): LiveAction<typeof scope> => ({
  key: "queue",
  name: "Send to queue",
  available,
  edit(draft) {
    draft.set(counter, value);
  },
  effect: "notify",
});
const [control] = result(world.edit((d) => [installAction(d, command(1))]));
check(control, "installed control");
let attempts = 0,
  failures = 0,
  fail = false;
const host = actionHost(world, (name) => {
  check(name === "notify", "effect name");
  attempts++;
  if (fail) {
    failures++;
    throw Error("OS refused");
  }
});
host.key("Tab", [control]);
let reducedMotion = false;
for (const patchCount of [1, 100, 0]) {
  reducedMotion = patchCount === 0;
  // The picture can change shape or disappear without creating new actions.
  const picture = Array.from({ length: patchCount }, (_, i) => ({
    x: i + (reducedMotion ? 0 : patchCount) + 0.5,
    action: control,
  }));
  const view = host.presentation(control);
  check(
    view?.name === "Send to queue" && view.focused && view.available,
    "one logical control",
  );
  check(
    picture.every((p) => p.action === control),
    "picture admission",
  );
}
check(reducedMotion, "reduced-motion view");
check(
  host.key("Enter", [control])?.kind === "completed" &&
    result(world.read(counter)) === 1 &&
    Number(attempts) === 1,
  "keyboard",
);
result(world.set(control, command(2)));
check(
  host.accessibility(control).kind === "completed" &&
    result(world.read(counter)) === 2 &&
    Number(attempts) === 2,
  "accessible current action",
);
result(world.set(control, command(3, false)));
check(
  host.key(" ", [control])?.kind === "unavailable" &&
    host.accessibility(control).kind === "unavailable" &&
    result(world.read(counter)) === 2 &&
    Number(attempts) === 2,
  "disabled",
);
result(world.set(control, command(3)));
// A queued activation captures the admission rather than the reusable key.
const queued = () => host.command(control);
result(world.withdraw(control));
const [replacement] = result(world.edit((d) => [installAction(d, command(4))]));
check(replacement, "installed replacement");
check(
  queued().kind === "refused" &&
    host.presentation(control) === undefined &&
    Number(attempts) === 2,
  "retired",
);
check(!host.presentation(replacement)?.focused, "focus did not retarget");
check(
  host.accessibility(replacement).kind === "completed" &&
    result(world.read(counter)) === 4 &&
    Number(attempts) === 3,
  "replacement",
);
fail = true;
result(world.set(replacement, command(5)));
const failure = host.command(replacement);
check(
  failure.kind === "effect failed" &&
    result(world.read(counter)) === 5 &&
    Number(attempts) === 4 &&
    Number(failures) === 1,
  "external failure retains accepted edit",
);
check(
  host.presentation(replacement)?.status === failure && Number(attempts) === 4,
  "status does not replay",
);

// A rejected physical edit cannot authorize an external effect.
const gone = result(world.install({ id: Symbol(), initial: 0 }));
result(world.withdraw(gone));
const [invalid] = result(
  world.edit((d) => [
    installAction(d, {
      key: "invalid",
      name: "Invalid",
      available: true,
      effect: "notify",
      edit(draft) {
        draft.set(gone, 1);
      },
    }),
  ]),
);
check(invalid, "installed invalid command");
check(
  host.command(invalid).kind === "refused" && Number(attempts) === 4,
  "rejected edit has no external effect",
);

// A class-backed action keeps its private receiver when the method is captured.
class PrivateAction implements LiveAction<typeof scope> {
  readonly key = "private";
  readonly name = "Private action";
  readonly available = true;
  readonly effect = undefined;
  readonly #value = 7;
  edit(draft: Edit<typeof scope>): undefined {
    draft.set(counter, this.#value);
    return undefined;
  }
}
const [privateAction] = result(
  world.edit((d) => [installAction(d, new PrivateAction())]),
);
check(privateAction, "installed class action");
check(
  host.command(privateAction).kind === "completed" &&
    result(world.read(counter)) === 7,
  "class-backed action",
);

// A headless command can edit without a drawing, focus or platform effect.
const [headless] = result(
  world.edit((d) => [
    installAction(d, {
      key: "archive",
      name: "Archive",
      available: true,
      effect: undefined,
      edit(draft) {
        draft.set(counter, 9);
      },
    }),
  ]),
);
check(headless, "installed headless");
check(
  host.command(headless).kind === "completed" &&
    result(world.read(counter)) === 9 &&
    Number(attempts) === 4,
  "headless",
);
// A submitted action must finish synchronously. Refuse its staged prefix
// even if the remainder tries to use the draft only after publication.
const bad = {
  ...command(10),
  async edit(draft: Edit<typeof scope>) {
    draft.set(counter, 10);
    await Promise.resolve();
    draft.set(counter, 11);
  },
};
// @ts-expect-error A delayed handler cannot supply a synchronous command.
result(world.set(replacement, bad));
check(host.focus(replacement), "focus live command");
const contract = argumentContract((arg: number) => arg);
const [target] = result(
  world.edit((d) => [
    // @ts-expect-error The same return contract holds for displayed arguments.
    installArgumentAction(d, { ...bad, contract }),
  ]),
);
check(target, "displayed command");
const pending = displayAction(world, target, 42);
check(pending, "displayed argument");
const revision = world.revision;
const fromKeyboard = host.key("Enter", [replacement]);
check(
  fromKeyboard?.kind === "refused" &&
    host.presentation(replacement)?.status === fromKeyboard,
  "failed keyboard request",
);
check(
  host.accessibility(replacement).kind === "refused",
  "failed accessible request",
);
check(
  pending.activate(world, () => {
    attempts++;
    return undefined;
  }).kind === "refused",
  "failed pointer request",
);
const invalidFlag = { ...command(12), available: "false" };
check(
  // @ts-expect-error A string cannot enable a disabled command.
  !world.set(replacement, invalidFlag).accepted,
  "invalid availability update",
);
check(
  // @ts-expect-error Invalid availability at birth must fail as well.
  !world.edit((d) => [installAction(d, invalidFlag)]).accepted,
  "invalid availability install",
);
// @ts-expect-error Grouped edits cannot return a promise instead of bindings.
check(!world.edit(bad.edit).accepted, "unresolved grouped edit");
await Promise.resolve();
check(
  world.revision === revision &&
    result(world.read(counter)) === 9 &&
    Number(attempts) === 4,
  "no prefix or external effect",
);
result(world.set(replacement, command(12)));
fail = false;
check(
  host.key("Enter", [replacement])?.kind === "completed" &&
    result(world.read(counter)) === 12 &&
    Number(attempts) === 5,
  "one corrected dispatch",
);
result(world.dispose());
