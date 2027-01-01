import { readTake, type Take } from "./settings";
import type { Instrument } from "./instrument";
import { $, btn, button, download, el, input, tell } from "./ui";

const message = (err: unknown) => (err instanceof Error ? err.message : String(err));
// [LAW:effects-at-boundaries] Persistence stays in the host. The same take can travel by file without browser storage.
export function libraryFor(scene: Instrument, read: () => Take, load: (t: Take) => void) {
  const key = "cm.studio.1." + scene.slug;
  const box = $<HTMLDialogElement>("#presets");
  const saved = $("#saved"),
    error = $("#error"),
    name = input("presetName");
  $("#scope").textContent =
    "This browser keeps your latest edits to " +
    scene.title +
    ". Save a named copy or take the settings, curves and action marks with you as JSON.";
  let library: { name: string; take: Take }[] = [];
  let draft: Take | undefined;
  try {
    const raw = localStorage.getItem(key + ".library");
    if (raw)
      library = JSON.parse(raw).map((item: { name: string; take: unknown }) => ({
        name: item.name,
        take: readTake(scene, item.take),
      }));
    const edit = localStorage.getItem(key);
    if (edit) draft = readTake(scene, JSON.parse(edit));
  } catch (err) {
    tell("Could not restore this workspace. " + message(err));
  }
  let failed = false;
  function remember(t: Take) {
    try {
      localStorage.setItem(key, JSON.stringify(t));
    } catch {
      if (!failed) tell("Autosave unavailable. Export JSON to keep this take.");
      failed = true;
    }
  }
  function update(next: typeof library) {
    localStorage.setItem(key + ".library", JSON.stringify(next));
    library = next;
  }
  function refresh() {
    saved.replaceChildren();
    if (!library.length) saved.append(el("p", "empty", "No saved copies yet."));
    for (const item of library) {
      const row = el("div", "saved-row");
      const choose = button(item.name, () => {
        load(item.take);
        box.close();
        tell("Loaded " + item.name);
      });
      const remove = button(
        "Delete " + item.name,
        () => {
          if (remove.textContent !== "Delete?") {
            remove.textContent = "Delete?";
            return;
          }
          try {
            update(library.filter((i) => i !== item));
            refresh();
          } catch (err) {
            error.textContent = message(err);
          }
        },
        "small",
      );
      remove.textContent = "Delete";
      row.append(choose, remove);
      saved.append(row);
    }
  }
  function open(save: boolean) {
    name.value = error.textContent = "";
    refresh();
    box.showModal();
    if (save) name.focus();
  }
  btn("library").onclick = () => open(false);
  btn("save").onclick = () => open(true);
  $("#saveForm").onsubmit = (e) => {
    e.preventDefault();
    const label = name.value.trim();
    if (!label || library.some((i) => i.name === label)) {
      error.textContent = "Give the copy a new name.";
      return;
    }
    try {
      update([{ name: label, take: read() }, ...library]);
      box.close();
      tell("Saved " + label);
    } catch {
      error.textContent = "Could not save locally. Export a JSON file instead.";
    }
  };
  btn("export").onclick = () => {
    const src = URL.createObjectURL(
      new Blob([JSON.stringify(read(), null, 2)], { type: "application/json" }),
    );
    download(scene.slug + "-" + read().seed + ".json", src);
    setTimeout(() => URL.revokeObjectURL(src), 15000);
  };
  const picker = input("file");
  btn("import").onclick = () => picker.click();
  picker.onchange = async () => {
    const file = picker.files?.[0];
    if (!file) return;
    picker.value = "";
    try {
      const next = readTake(scene, JSON.parse(await file.text()));
      load(next);
      box.close();
      tell("Loaded " + file.name);
    } catch (err) {
      error.textContent = "Import failed. " + message(err);
    }
  };
  return { draft, remember };
}
