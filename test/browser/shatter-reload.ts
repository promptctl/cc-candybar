import { land, until } from "./runner";

// Keep the test alive in the parent while Chrome reloads the actual
// prototype. Each navigation gets new controls and a new player.
land((async () => {
  const frame = document.createElement("iframe");
  frame.width = "1200";
  frame.height = "940";
  document.body.append(frame);
  const page = () => frame.contentDocument!;
  const input = (id: string) => page().querySelector<HTMLInputElement>("#" + id)!;
  function set(id: string, value: string) {
    const control = input(id);
    control.value = value;
    control.dispatchEvent(new Event("input", { bubbles: true }));
    control.dispatchEvent(new Event("change", { bubbles: true }));
  }
  async function open(query?: string) {
    const previous = page();
    if (query === undefined) frame.contentWindow!.location.reload();
    else frame.src = "shatter.html" + query;
    await until("a fresh Shatter player", () => page() !== previous && input("play")?.disabled === false);
  }
  const code = () => input("code").textContent;
  const demo = "?at=0&seed=813&segments=24&shatterEffect=burn";
  await open(demo);
  const original = code();
  input("save").click();
  set("presetName", "Original");
  input("savePreset").click();
  set("seed", "671");
  set("assembleEffect", "random");
  input("entryPool").querySelector<HTMLButtonElement>('[aria-label="Scan in"]')!.click();
  input("assembleEffectRoll").click();
  input("assembleMotionLock").click();
  input("assembleMotionCurve").click();
  set("curveTo", "7");
  input("curveDone").click();
  set("assembleMotion", "2.5");
  const tuned = code();
  // No waiting for a debounce. The very last slider edit must survive.
  await open();
  if (code() !== tuned || input("seed").value !== "671" || input("assembleMotionLock").ariaPressed !== "true" ||
      input("assembleMotion").value !== "2.5" || input("assembleMotion").max !== "7" ||
      input("entryPool").querySelector('[aria-label="Scan in"]')!.ariaPressed !== "false")
    throw Error("Reload lost the edited mix, lock, seed or slider range");
  if (page().querySelectorAll("#preset option").length !== 2 || input("preset").value)
    throw Error("Autosave should be separate from the named preset");
  await open("?at=0&segments=12&shatterEffect=scan");
  if (input("shatterEffect").value !== "scan" || !page().querySelector<HTMLInputElement>('[name="segmentCount"]:checked')?.matches('[value="12"]'))
    throw Error("Autosave overrode an explicit demo link");
  await open("");
  if (code() !== tuned) throw Error("The plain Shatter URL did not resume the last edits");
  set("preset", "Original");
  await open();
  if (code() !== original || input("preset").value !== "Original") throw Error("The selected preset was lost or overwritten");
  input("reset").click();
  const reset = code();
  await open();
  if (input("preset").value || code() !== reset) throw Error("Reload reverted Reset");
  return "restored";
})());
