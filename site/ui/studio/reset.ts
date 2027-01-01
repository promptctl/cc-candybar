import { button } from "./ui";

export function resetButton(id: string, name: string, restore: () => void) {
  const reset = button("Reset " + name, restore, "setting-reset bare", "reset");
  reset.type = "button";
  reset.id = id + "Reset";
  return reset;
}
