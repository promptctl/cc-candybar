import { mixSeed } from "../../../src/utils/seed";
import { randomSettings } from "./randomize";
import { settingLocks } from "./locks";
import { download } from "../download";
import type { easingControls } from "./controls";
import { endpointError, quantity, stagger } from "./ranges";
import { entrySettings, exitSettings, isRandomEffect, rollEntry, rollExit } from "./effects";
import { unpack, type Parameters, type Selections } from "./parameters";

const prefix = "cc-candybar.shatter.";
// Keep the working copy outside the namespace of user-named presets.
const currentKey = "cc-candybar.shatter-current";
type Seeds = { seed: number; autoPass: number; drawSeed: number };
type Choice = { select: HTMLSelectElement; initial: string; parse: (value: unknown) => string };

export function presets(settings: () => Parameters & Seeds, segments: HTMLInputElement[], ranges: HTMLInputElement[],
  choices: Choice[], easing: ReturnType<typeof easingControls>, restore: (values: Seeds & Selections) => void) {
  const timing = ranges.filter((input) => input.closest(".start-time"));
  const selects = choices.map(({ select }) => select);
  const toggles = [...document.querySelectorAll<HTMLInputElement>('.settings input[type="checkbox"]')];
  const menu = document.querySelector<HTMLSelectElement>("#preset")!;
  const status = document.getElementById("presetStatus")!;
  const dialog = document.querySelector<HTMLDialogElement>("#saveDialog")!;
  const name = document.querySelector<HTMLInputElement>("#presetName")!;
  const file = document.querySelector<HTMLInputElement>("#presetFile")!;
  const controls = [...ranges, ...selects, ...toggles];
  const locks = settingLocks([...controls, document.querySelector<HTMLInputElement>("#seed")!, segments[0]!], edited);

  function capture() {
    return {
      ...settings(), locks: locks.snapshot(), ramps: easing.snapshot(),
      segmentCount: Number(segments.find((option) => option.checked)!.value),
    };
  }
  const snapshot = () => JSON.stringify(capture(), null, 2);

  // Coalesce slider and curve drags. Flush the final edit even when
  // the user reloads before the timer runs.
  let pending: number | undefined;
  function flush() {
    if (pending === undefined) return;
    clearTimeout(pending);
    pending = undefined;
    try {
      localStorage.setItem(currentKey, JSON.stringify({
        query: location.search, preset: menu.value, ...capture(),
      }));
    } catch {
      status.textContent = "Could not autosave. Use Export JSON to keep these settings.";
    }
  }
  function remember() {
    clearTimeout(pending);
    pending = window.setTimeout(flush, 150);
  }
  window.addEventListener("pagehide", flush);
  document.addEventListener("visibilitychange", () => { if (document.hidden) flush(); });

  // [LAW:locality-or-seam] The old flat files used HTML names for values
  // and IDs for curves. Only numeric ramps still have a target in the editor.
  function legacy(data: Record<string, unknown>, ramps: Record<string, unknown>) {
    // A preset predating a group omits every control in it. A partially
    // missing group is still an incomplete file.
    if (!("assembleAfter" in data) && !("assembleDelay" in data)) {
      if (!["first", "last", "cold"].includes(String(data.handoff))) throw Error("Invalid assembly timing.");
      data.assembleAfter = data.handoff === "first" ? 0 : 100;
      data.assembleDelay = 0;
    }
    const staggers = ranges.filter(({ id }) => stagger(id));
    if (staggers.every(({ name }) => !(name in data))) {
      // Older stagger curves scaled time gaps and cannot describe a segment count.
      for (const input of staggers) {
        data[input.name] = Number(input.defaultValue);
        delete ramps[input.id];
      }
    }
    const burst = ["piecesPerSegment", "travelDistance"];
    if (burst.every((key) => !(key in data))) {
      for (const input of ranges) if (burst.includes(input.name)) data[input.name] = Number(input.defaultValue);
    }
    // Older speed controls drove both starting intervals and segment
    // motion. Restore both from their shared setting, including the range.
    if (!("shatterMotion" in data) && !("assembleMotion" in data)) {
      for (const effect of ["shatter", "assemble"] as const) {
        data[effect + "Motion"] = data[effect + "Speed"];
        const ramp = ramps[effect];
        if (ramp) ramps[`${effect}Motion`] = ramp;
      }
    }
    data.holdSeconds = 0;
    const fields = new Map(ranges.filter((input) => !input.closest("#gatherSettings, #exitLetterSettings")).map((input) => [input.id, data[input.name]]));
    fields.set("scramble", data.scramble);
    fields.set("oneAtATime", data.oneAtATime ?? false);
    for (const { select, initial } of choices) fields.set(select.id, select.id in data ? data[select.id] : initial);
    return fields;
  }

  function load(preset: string, current = false) {
    const data = JSON.parse(preset);
    // Fresh demo links specify a starting configuration. On reload,
    // resume edits to that demo even if the original URL still has flags.
    if (current && location.search && data?.query !== location.search) return;
    const { seed, drawSeed = seed, autoPass = 0, locks: locked = [] } = data ?? {};
    if (![seed, drawSeed].every((n) => Number.isInteger(n) && n >= 0 && n <= 0xffff_ffff) ||
        !Array.isArray(locked) || locked.some((key) => typeof key !== "string")) throw Error("Invalid Shatter preset.");
    if (!Number.isSafeInteger(autoPass) || autoPass < 0) throw Error("Invalid Auto pass.");
    const grouped = "effects" in data;
    const ramps = grouped ? data.ramps : data.easing?.ramps ?? {};
    const fields = grouped ? unpack(data) : legacy(data, ramps);
    const effects = grouped ? data.effects : data;
    apply({ seed, drawSeed, autoPass, ...exitSettings(effects), ...entrySettings(effects) },
      fields, easing.parse(ramps), data.segmentCount ?? 0, locked);
    if (current) menu.value = data.preset ?? "";
  }

  // Read the entire preset before touching the running animation.
  function apply(seeds: Seeds & Selections, fields: ReadonlyMap<string, unknown>, ramps: ReturnType<typeof easing.snapshot>,
    segmentCount: number, locked: string[]) {
    const layout = segments.find((option) => Number(option.value) === segmentCount);
    if (!layout) throw Error("Unknown segment count.");
    const flags = toggles.map((input) => {
      const checked = fields.has(input.id) ? fields.get(input.id) : input.defaultChecked;
      if (typeof checked !== "boolean") throw Error("Invalid setting for " + input.id + ".");
      return { input, checked };
    });
    const selected = choices.map(({ select, parse }) => ({ select, value: parse(fields.get(select.id)) }));
    const values = new Map<string, number>();
    for (const input of ranges) {
      const value = fields.has(input.id) ? fields.get(input.id) : Number(input.defaultValue);
      if (typeof value !== "number") throw Error("Missing value for " + input.id + ".");
      if (quantity(input.id)) {
        const error = endpointError(input.id, value);
        if (error) throw Error(input.name + " — " + error);
        const ramp = ramps[input.id];
        if (ramp?.sliderFrom !== undefined &&
            (value < Math.min(ramp.sliderFrom, ramp.to) || value > Math.max(ramp.sliderFrom, ramp.to)))
          throw Error("Invalid slider range for " + input.name + ".");
      } else {
        const probe = input.cloneNode() as HTMLInputElement;
        probe.value = String(value);
        if (probe.valueAsNumber !== value) throw Error("Invalid setting for " + input.name + ".");
      }
      values.set(input.id, value);
    }
    easing.restore(ramps, values);
    layout.checked = true;
    for (const input of timing) input.valueAsNumber = values.get(input.id)!;
    for (const { select, value } of selected) select.value = value;
    for (const { input, checked } of flags) input.checked = checked;
    locks.restore(locked);
    restore(seeds);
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
    const navigation = performance.getEntriesByType("navigation")[0] as PerformanceNavigationTiming | undefined;
    if (!location.search || navigation?.type === "reload") {
      const current = localStorage.getItem(currentKey);
      if (current) {
        try {
          load(current, true);
        } catch {
          status.textContent = "Could not restore the last settings. Edit a setting to start a new autosave.";
        }
      }
    }
  } catch {
    status.textContent = "Browser storage unavailable. Use Export JSON to save settings.";
  }
  menu.onchange = () => {
    try {
      load(localStorage.getItem(prefix + menu.value)!);
      status.textContent = "";
      remember();
    } catch {
      status.textContent = "Could not load “" + menu.value + "”.";
      menu.value = "";
    }
  };
  function edited() {
    menu.value = "";
    status.textContent = "";
    remember();
  }
  for (const control of [...controls, ...segments])
    control.addEventListener("input", edited);
  document.getElementById("seed")!.addEventListener("change", edited);
  for (const id of ["reset", "shuffle"]) document.getElementById(id)!.addEventListener("click", edited);

  function randomize(panel?: HTMLElement) {
    const unlocked = locks.unlocked(panel);
    if (!unlocked.length) {
      status.textContent = panel ? "All settings in this panel are locked." : "All settings are locked.";
      return;
    }
    const current = capture();
    const keys = new Set(unlocked.map((control) => control.id || control.name));
    // Panel changes and a locked animation seed leave Auto's current pass
    // intact. Advance the settings draw independently so the next click is new.
    const roll = randomSettings(mixSeed(current.drawSeed + 1), {
      segmentCount: keys.has("segmentCount") ? undefined : current.segmentCount,
      exitOneAtATime: keys.has("exitOneAtATime") ? undefined : current.exit.oneAtATime,
      oneAtATime: keys.has("oneAtATime") ? undefined : current.entry.oneAtATime,
    });
    const fields = unpack(current);
    const { effects, ramps } = current;
    for (const key of fields.keys()) {
      if (!keys.has(key)) continue;
      fields.set(key, roll[key]);
      if (quantity(key)) {
        if (roll.ramps[key]) ramps[key] = roll.ramps[key];
        else delete ramps[key];
      }
    }
    // A panel roll respects the enabled pool and automatic selection mode.
    if (keys.has("shatterEffect") && isRandomEffect(effects.exit)) {
      fields.set("shatterEffect", effects.exit);
      effects.exitRoll = rollExit(effects.exit, effects, current.seed).exitRoll;
    }
    if (keys.has("assembleEffect") && isRandomEffect(effects.entry)) {
      fields.set("assembleEffect", effects.entry);
      effects.entryRoll = rollEntry(effects.entry, effects, current.seed).entryRoll;
    }
    const seeds = { ...effects, seed: keys.has("seed") ? roll.seed : current.seed,
      autoPass: keys.has("seed") ? 0 : current.autoPass, drawSeed: roll.seed };
    apply(seeds, fields, ramps, roll.segmentCount, current.locks);
    edited();
  }
  document.getElementById("randomize")!.onclick = () => randomize();
  const panelButton = document.getElementById("randomizePanel")!;
  panelButton.onclick = () => randomize(document.getElementById(panelButton.getAttribute("aria-controls")!)!);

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
      remember();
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
      status.textContent = "Loaded " + selected.name + ". Use Save preset to give it a name.";
      remember();
    } catch (err) {
      status.textContent = "Could not load " + selected.name + ". " + (err instanceof Error ? err.message : "");
    }
  };
  return edited;
}
