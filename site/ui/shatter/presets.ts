import { download } from "../download";

const prefix = "cc-candybar.shatter.";

// [LAW:one-source-of-truth] Slider names carry the units in exported files.
// Their bounds and steps also define what can be loaded without rounding.
export function presets(getSeed: () => number, restore: (seed: number) => void) {
  const ranges = [...document.querySelectorAll<HTMLInputElement>(".settings input[type=range]")];
  const handoff = document.querySelector<HTMLSelectElement>("#handoff")!;
  const scramble = document.querySelector<HTMLInputElement>("#scramble")!;
  const menu = document.querySelector<HTMLSelectElement>("#preset")!;
  const status = document.getElementById("presetStatus")!;
  const dialog = document.querySelector<HTMLDialogElement>("#saveDialog")!;
  const name = document.querySelector<HTMLInputElement>("#presetName")!;
  const file = document.querySelector<HTMLInputElement>("#presetFile")!;

  function snapshot() {
    return JSON.stringify({
      seed: getSeed(), handoff: handoff.value, scramble: scramble.checked,
      ...Object.fromEntries(ranges.map((input) => [input.name, input.valueAsNumber])),
    }, null, 2);
  }

  function load(text: string) {
    const data = JSON.parse(text);
    if (!Number.isInteger(data?.seed) || data.seed < 0 || data.seed > 0xffff_ffff ||
        ![...handoff.options].some((option) => option.value === data.handoff) ||
        typeof data.scramble !== "boolean") throw Error("Invalid Shatter preset.");
    // Presets saved before stagger was adjustable have neither field.
    if (!("shatterStagger" in data) && !("assembleStagger" in data)) {
      data.shatterStagger = 1;
      data.assembleStagger = 1;
    }
    // Read the entire preset before touching the running animation.
    const values = ranges.map((input) => {
      const value = data[input.name];
      const probe = input.cloneNode() as HTMLInputElement;
      probe.value = String(value);
      if (probe.valueAsNumber !== value) throw Error("Invalid setting for " + input.name + ".");
      return value;
    });
    ranges.forEach((input, i) => { input.valueAsNumber = values[i]; });
    handoff.value = data.handoff;
    scramble.checked = data.scramble;
    restore(data.seed);
  }

  function refresh(selected: string) {
    const names = Object.keys(localStorage).filter((key) => key.startsWith(prefix))
      .map((key) => key.slice(prefix.length)).sort();
    menu.options.length = 1;
    for (const value of names) menu.add(new Option(value, value));
    menu.value = selected;
  }
  try {
    refresh("");
  } catch {
    status.textContent = "Browser storage unavailable. Use Export JSON to save settings.";
  }
  menu.onchange = () => {
    try {
      load(localStorage.getItem(prefix + menu.value)!);
      status.textContent = "";
    } catch {
      status.textContent = "Could not load “" + menu.value + "”.";
      menu.value = "";
    }
  };
  function edited() {
    menu.value = "";
    status.textContent = "";
  }
  for (const control of [...ranges, handoff, scramble]) control.addEventListener("input", edited);
  document.getElementById("seed")!.addEventListener("change", edited);
  for (const id of ["reset", "shuffle"]) document.getElementById(id)!.addEventListener("click", edited);

  const error = document.getElementById("saveError")!;
  function saveLabel() {
    const exists = [...menu.options].some((option) => option.value && option.value === name.value.trim());
    document.getElementById("savePreset")!.textContent = exists ? "Replace preset" : "Save";
    error.textContent = "";
  }
  name.oninput = saveLabel;
  document.getElementById("save")!.onclick = () => {
    name.value = menu.value;
    saveLabel();
    dialog.showModal();
    name.select();
  };
  document.getElementById("cancelSave")!.onclick = () => dialog.close();
  document.getElementById("saveForm")!.onsubmit = (event) => {
    event.preventDefault();
    const value = name.value.trim();
    if (!value) {
      error.textContent = "Enter a preset name.";
      return;
    }
    try {
      localStorage.setItem(prefix + value, snapshot());
      refresh(value);
      status.textContent = "";
      dialog.close();
    } catch {
      error.textContent = "Could not save in this browser. Use Export JSON instead.";
    }
  };
  document.getElementById("export")!.onclick = () => {
    download({ filename: (menu.value || "shatter") + ".json", type: "application/json",
      bytes: new TextEncoder().encode(snapshot() + "\n").buffer });
  };
  document.getElementById("import")!.onclick = () => file.click();
  file.onchange = async () => {
    const selected = file.files?.[0];
    if (!selected) return;
    file.value = "";
    try {
      load(await selected.text());
      menu.value = "";
      status.textContent = "Loaded " + selected.name + ". Use Save preset to keep it in this browser.";
    } catch (err) {
      status.textContent = "Could not load " + selected.name + ". " + (err instanceof Error ? err.message : "");
    }
  };
}
