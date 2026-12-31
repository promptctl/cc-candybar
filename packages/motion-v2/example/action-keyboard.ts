import { actionHost, createWorld, installAction } from "@promptctl/candymotion";
import { result } from "./result.js";

// A native button supplies the accessible target. The canvas only paints it.
export function checkActionKeyboard() {
  const world = createWorld(Symbol("keyboard"));
  const count = result(world.install({ id: Symbol(), initial: 0 }));
  const [action] = result(
    world.edit((d) => [
      installAction(d, {
        key: "send",
        name: "Send to queue",
        available: true,
        effect: "notify",
        edit(draft) {
          draft.set(count, 1);
        },
      }),
    ]),
  );
  if (!action) throw Error("missing action");
  let effects = 0;
  const host = actionHost(world, () => {
    effects++;
  });
  const root = document.createElement("div");
  const button = document.createElement("button");
  const canvas = document.createElement("canvas");
  const status = document.createElement("output");
  function paint() {
    const view = host.presentation(action!);
    button.textContent = view?.name ?? "";
    button.disabled = !view?.available;
    status.textContent = view?.status?.kind ?? "";
  }
  paint();
  root.append(canvas, button, status);
  document.body.append(root);
  const keys = (event: KeyboardEvent) => {
    if (
      document.activeElement !== document.body &&
      document.activeElement !== button
    )
      return;
    if (event.key === "Tab") {
      event.preventDefault();
      host.key("Tab", [action]);
      button.focus();
    } else if (
      document.activeElement === button &&
      (event.key === "Enter" || event.key === " ")
    ) {
      event.preventDefault();
      host.key(event.key, [action]);
      paint();
    }
  };
  const click = () => {
    host.accessibility(action);
    paint();
  };
  const focus = () => {
    host.focus(action);
    paint();
  };
  const blur = () => {
    host.focus(undefined);
  };
  document.addEventListener("keydown", keys);
  button.addEventListener("click", click);
  button.addEventListener("focus", focus);
  button.addEventListener("blur", blur);
  try {
    document.body.dispatchEvent(
      new KeyboardEvent("keydown", {
        key: "Tab",
        bubbles: true,
        cancelable: true,
      }),
    );
    if (
      document.activeElement !== button ||
      !host.presentation(action)?.focused
    )
      throw Error("focus");
    for (let i = 0; i < 100; i++) canvas.getContext("2d")?.fillRect(i, 0, 1, 1);
    canvas.remove();
    if (
      document.activeElement !== button ||
      !host.presentation(action)?.focused
    )
      throw Error("removing the picture changed focus");
    button.dispatchEvent(
      new KeyboardEvent("keydown", {
        key: "Enter",
        bubbles: true,
        cancelable: true,
      }),
    );
    if (result(world.read(count)) !== 1 || effects !== 1)
      throw Error("keyboard activation");
    result(
      world.set(action, {
        key: "send",
        name: "Send revised",
        available: true,
        effect: "notify",
        edit(draft) {
          draft.set(count, 2);
        },
      }),
    );
    paint();
    if (button.textContent !== "Send revised") throw Error("current name");
    button.click();
    if (
      result(world.read(count)) !== 2 ||
      Number(effects) !== 2 ||
      status.textContent !== "completed"
    )
      throw Error("accessible activation");
    return { focus: true, keyboard: 1, accessibility: 1 };
  } finally {
    document.removeEventListener("keydown", keys);
    root.remove();
    world.dispose();
  }
}
