import { thumbnail } from "./curve";
import { curveName } from "./curve-library";
import { editCurve } from "./editor";
import { roll, snap, withRamp, type Take } from "./settings";
import type { Control, Frame, Instrument, Range } from "./instrument";
import { $, btn, button, el, fill, icon, tell } from "./ui";

export interface Binding {
  read(): Take;
  commit(take: Take, group?: string): void;
}
export const formatUnit = (unit: string) =>
  unit && !"%°×/".includes(unit[0]!) ? " " + unit : unit;
export function rangeEditor(c: Control & Range, store: Binding) {
  const { values, ramps } = store.read();
  const track = ramps[c.key];
  editCurve(c, values[c.key]!, track && "curve" in track ? track : undefined, (start, ramp) =>
    store.commit(withRamp(store.read(), c.key, start, ramp)),
  );
}

// [LAW:composability] An inspector row knows one control. No instrument branches live here.
export function toggleLock(store: Binding, key: string) {
  const t = store.read();
  store.commit({
    ...t,
    locked: t.locked.includes(key) ? t.locked.filter((k) => k !== key) : [...t.locked, key],
  });
}
export function row(c: Control, store: Binding, parent: HTMLElement) {
  const { label, key } = c;
  const cell = el("div", "knob " + c.kind),
    top = el("div", "line"),
    name = el("span", "label", label);
  cell.dataset.key = key;
  parent.append(cell);
  cell.append(top);
  top.append(name);
  const reset = button(
    "Reset " + label,
    () => store.commit(withRamp(store.read(), key, c.initial)),
    "bare",
    "reset",
  );
  const lock = button("Lock " + label, () => toggleLock(store, key), "bare");
  const canRoll = c.roll !== false;
  const single = button(
    "Randomize " + label,
    () => store.commit(roll(store.read(), [c])),
    "bare",
    "dice",
  );
  const buttons = el("div", "actions");
  buttons.append(reset);
  if (canRoll) buttons.append(single, lock);
  const current = () => store.read().values[key]!;
  function set(n: number, group?: string) {
    const t = store.read(),
      value = snap(c, n),
      previous = t.ramps[key];
    if (value !== current())
      store.commit(
        withRamp(t, key, value, previous && "curve" in previous ? previous : undefined),
        group,
      );
  }
  let refresh: () => void;
  let meter: (f: Frame) => void = () => {};
  if (c.kind === "range") {
    const readout = el("label", "entry"),
      value = el("input"),
      slider = el("input");
    for (const field of [value, slider]) {
      field.type = field === slider ? "range" : "number";
      field.min = String(c.min);
      field.max = String(c.max);
      field.step = String(c.step);
      field.setAttribute("aria-label", label + (field === slider ? "" : " value"));
    }
    readout.append(value, el("span", "", c.unit));
    top.append(readout, buttons);
    const edit = button("Animate " + label, () => rangeEditor(c, store), "bare ease");
    const canvas = el("canvas");
    canvas.width = canvas.height = 96;
    const active = el("div", "ramp");
    const path = el("button"),
      live = el("output");
    path.onclick = edit.onclick;
    active.append(path, live);
    buttons.prepend(edit);
    cell.append(slider, active);
    slider.oninput = () => set(slider.valueAsNumber, "slider-" + key);
    value.onfocus = () => value.select();
    value.onkeydown = (e) => {
      if (e.key === "Enter") value.blur();
    };
    value.onchange = () => {
      if (Number.isFinite(value.valueAsNumber)) set(value.valueAsNumber);
      value.value = String(current());
    };
    refresh = () => {
      const r = store.read().ramps[key];
      if (document.activeElement !== value) value.value = String(current());
      slider.value = String(current());
      fill(slider);
      edit.ariaPressed = String(!!r);
      active.hidden = !r;
      if (r && "points" in r) {
        edit.replaceChildren(icon("curve"));
        path.textContent = "Clear recorded motion ×";
        path.onclick = () => store.commit(withRamp(store.read(), key, current()));
      } else if (r) {
        path.onclick = edit.onclick;
        edit.replaceChildren(canvas);
        thumbnail(canvas, r.curve);
        path.textContent = curveName(r.curve) + " → " + r.to + formatUnit(c.unit);
      } else edit.replaceChildren(icon("curve"));
    };
    meter = (f) => {
      if (!active.hidden) live.textContent = Number(f.get(key).toFixed(2)) + formatUnit(c.unit);
    };
  } else if (c.kind === "choice") {
    const group = el("div", "choices");
    group.setAttribute("role", "group");
    group.setAttribute("aria-label", label);
    const options = c.labels.map((n, i) => button(n, () => set(i)));
    group.append(...options);
    top.append(buttons);
    cell.append(group);
    refresh = () => options.forEach((o, i) => (o.ariaPressed = String(current() === i)));
  } else {
    const on = button(label, () => set(1 - current()), "bare switch");
    on.setAttribute("role", "switch");
    top.append(on, buttons);
    refresh = () => (on.ariaChecked = String(!!current()));
  }
  return {
    sync() {
      if (canRoll) {
        const held = store.read().locked.includes(key);
        lock.replaceChildren(icon(held ? "lock" : "unlock"));
        lock.ariaPressed = String(held);
        single.disabled = held;
        lock.title = (held ? "Unlock " : "Lock ") + label + " for rolls";
      }
      reset.disabled = current() === c.initial && !store.read().ramps[key];
      refresh();
    },
    meter,
  };
}
export function inspector(scene: Instrument, store: Binding) {
  const tabs = $("#tabs"),
    body = $("#panels");
  let selected = 0;
  const panels = scene.panels.map(({ name, controls, hint }, i) => {
    const tab = button(name, () => open(i));
    tab.setAttribute("role", "tab");
    tab.id = "tab" + i;
    tab.setAttribute("aria-controls", "panel" + i);
    tabs.append(tab);
    const panel = el("div", "controlset");
    panel.id = "panel" + i;
    panel.setAttribute("role", "tabpanel");
    panel.setAttribute("aria-labelledby", tab.id);
    body.append(panel);
    const rows = controls.map((c) => row(c, store, panel));
    panel.append(el("p", "hint", hint));
    return { panel, tab, rows };
  });
  function open(i: number) {
    selected = i;
    panels.forEach(({ tab, panel }, j) => {
      panel.hidden = i !== j;
      tab.ariaSelected = String(i === j);
      tab.tabIndex = i === j ? 0 : -1;
    });
    btn("rollPanel").replaceChildren(icon("dice"), "Roll " + scene.panels[i]!.name);
  }
  tabs.onkeydown = (e) => {
    if (e.key === "ArrowLeft" || e.key === "ArrowRight") {
      open((selected + panels.length + (e.key === "ArrowLeft" ? -1 : 1)) % panels.length);
      panels[selected]!.tab.focus();
    }
  };
  btn("rollPanel").onclick = () => rollGroup(store, scene.panels[selected]!.controls);
  open(0);
  return {
    focus(key: string) {
      open(scene.panels.findIndex((p) => p.controls.some((c) => c.key === key)));
    },
    sync() {
      for (const p of panels) for (const r of p.rows) r.sync();
    },
    tick(f: Frame) {
      for (const r of panels[selected]!.rows) r.meter(f);
    },
  };
}
export function rollGroup(store: Binding, items: readonly Control[]) {
  const t = store.read();
  const unlocked = items.filter((c) => c.roll !== false && !t.locked.includes(c.key));
  if (!unlocked.length) {
    tell("Unlock a control to roll it.");
    return;
  }
  store.commit(roll(t, unlocked));
  tell(
    "Rolled " +
      unlocked.length +
      (unlocked.length === 1 ? " control" : " controls") +
      " · Undo to go back",
  );
}
