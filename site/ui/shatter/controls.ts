import { curveEditor, thumbnail } from "./curve";
import { parseCurve, type Curve } from "./easing";
import { clocks, type Quantity, type Ramps } from "./ramps";
import { endpointError, pieceCount, quantity, whole, type SliderRamp } from "./ranges";
import { resetButton } from "./reset";

const spans = {
  shatter: "From the first segment to exit to the last.",
  assemble: "From the first segment to assemble to the last.",
  starts: "From the first gap between starts to the last. Doubling the rate halves the gap.",
  order: "How many segments ahead the seed can pick as the sequence progresses. Zero keeps the selected order.",
  scene: "Over the first second of each pass.",
  reading: "Over the first second of the switch to Juiced, then in reverse on the way back.",
};

type Saved = Partial<Record<Quantity, SliderRamp>>;
const field = (id: string) => document.querySelector<HTMLInputElement>("#" + id)!;
const keys = Object.keys(clocks) as Quantity[];

// [LAW:parse-dont-validate] Every adjustable curve has two endpoints in the
// same units as its slider, including when it comes from an older preset.
function parse(data: unknown): Saved {
  const parsed: Saved = {};
  if (data === undefined) return parsed;
  if (!data || typeof data !== "object" || Array.isArray(data)) throw Error("Invalid easing settings.");
  for (const [name, value] of Object.entries(data)) {
    if (!quantity(name)) throw Error("Unknown easing target.");
    if (endpointError(name, value?.to)) throw Error("Invalid end value for " + name + ".");
    const ramp: SliderRamp = { to: value.to, curve: parseCurve(value.curve) };
    if (value.sliderFrom !== undefined) {
      if (endpointError(name, value.sliderFrom)) throw Error("Invalid slider range for " + name + ".");
      ramp.sliderFrom = value.sliderFrom;
    }
    parsed[name] = ramp;
  }
  return parsed;
}

function track(input: HTMLInputElement) {
  const { min, max, step, id } = input;
  const precision = quantity(id) && whole(id) ? "1" : "any";
  return (value: number, ramp?: SliderRamp) => {
    const start = ramp?.sliderFrom ?? value;
    input.min = ramp ? String(Math.min(start, ramp.to)) : value < Number(min) ? String(value) : min;
    input.max = ramp ? String(Math.max(start, ramp.to)) : value > Number(max) ? String(value) : max;
    input.step = ramp || input.min !== min || input.max !== max ? precision : step;
    input.valueAsNumber = value;
    // Removing a curve keeps its start, even between the original ticks.
    if (input.valueAsNumber !== value) {
      input.step = "any";
      input.valueAsNumber = value;
    }
  };
}

export function easingControls(change: (id: Quantity) => void) {
  const root = document.querySelector<HTMLElement>("#curveEditor")!;
  const settings = document.querySelector<HTMLElement>(".settings")!;
  const title = document.getElementById("curveTitle")!;
  const hint = document.getElementById("curveHint")!;
  const from = field("curveFrom"), to = field("curveTo");
  const remove = root.querySelector<HTMLButtonElement>("#curveRemove")!;
  const done = root.querySelector<HTMLButtonElement>("#curveDone")!;
  const reset = root.querySelector<HTMLButtonElement>("#curveReset")!;
  const links = new Map<Quantity, { edit: HTMLButtonElement; set: ReturnType<typeof track> }>();
  let ramps: Ramps = {};
  let target: Quantity;
  function rangeHint(key: Quantity) {
    hint.textContent = spans[clocks[key]] +
      (key === "assemble" ? " One at a time overrides this setting." : "") +
      " From and To set the slider range." +
      (pieceCount(key) ? " Zero uses Auto." : "");
  }

  function reflect(key: Quantity) {
    const button = links.get(key)!.edit;
    const curve = ramps[key]?.curve;
    button.classList.toggle("active", !!curve);
    const text = button.querySelector("span")!;
    const ramp = ramps[key];
    text.textContent = ramp ? "→ " + (pieceCount(key) && !ramp.to ? "Auto" : ramp.to) : "Curve";
    const output = field(key).labels![0]!.querySelector("output")!;
    output.ariaLive = ramp ? "off" : null;
    thumbnail(button.querySelector("canvas")!, curve);
    if (!root.hidden && key === target) remove.disabled = reset.disabled = !curve;
  }
  function clearCurve(key: Quantity) {
    delete ramps[key];
    links.get(key)!.set(field(key).valueAsNumber);
  }
  function apply(value: Curve) {
    if (!from.validity.valid || !to.validity.valid) return;
    const start = from.valueAsNumber;
    const current = ramps[target];
    if (current && current.to === to.valueAsNumber && field(target).valueAsNumber === start)
      current.curve = value;
    else {
      const ramp = { curve: value, to: to.valueAsNumber };
      ramps[target] = ramp;
      links.get(target)!.set(start, ramp);
    }
    reflect(target);
    change(target);
  }
  const editor = curveEditor(root, apply);

  function open(key: Quantity) {
    target = key;
    const input = field(key);
    const tab = input.closest("[aria-labelledby]")!.getAttribute("aria-labelledby")!;
    title.textContent = document.getElementById(tab)!.textContent + " · " + input.labels![0]!.firstChild!.textContent!.trim();
    const start = input.valueAsNumber;
    const unit = key === "gravity" ? "g" : key === "tokens" ? "" : (input.dataset.unit ?? "×").trim();
    for (const control of [from, to]) {
      const caption = control === from ? "From" : "To";
      control.previousElementSibling!.textContent = unit ? caption + " (" + unit + ")" : caption;
      control.step = whole(key) ? "1" : "any";
      control.setCustomValidity("");
    }
    from.value = from.defaultValue = input.value;
    const end = start > Number(input.min) ? Number(input.min) : Number(input.max);
    to.value = to.defaultValue = String(ramps[key]?.to ?? end);
    rangeHint(key);
    const curve = ramps[key]?.curve;
    editor.show(curve);
    settings.hidden = true;
    root.hidden = false;
    reflect(key);
    // Keep the moving bar in view while comparing presets on a phone.
    root.querySelector(".curve-library")!.scrollIntoView({ block: "nearest" });
    root.querySelector<HTMLButtonElement>('#curveFamilies [aria-pressed="true"]')!.focus({ preventScroll: true });
  }
  function close() {
    if (root.hidden) return;
    root.hidden = true;
    settings.hidden = false;
    links.get(target)!.edit.focus({ preventScroll: true });
  }
  for (const key of keys) {
    const input = field(key);
    const label = input.labels![0]!;
    const wrapper = document.createElement("div");
    wrapper.className = "quantity";
    const button = document.createElement("button");
    button.id = key + "Curve";
    button.className = "curve-edit";
    button.setAttribute("aria-controls", root.id);
    const name = label.firstChild!.textContent!.trim();
    button.title = "Edit easing for " + name;
    button.setAttribute("aria-label", button.title);
    const icon = document.createElement("canvas");
    icon.width = 88;
    icon.height = 72;
    icon.setAttribute("aria-hidden", "true");
    button.append(icon, document.createElement("span"));
    button.onclick = () => open(key);
    // Global shortcuts can edit the start while this editor is open.
    input.addEventListener("input", () => {
      if (!root.hidden && key === target) from.value = input.value;
    });
    const set = track(input);
    const restore = resetButton(key, name, () => {
      clearCurve(key);
      set(Number(input.defaultValue));
      reflect(key);
      change(key);
    });
    label.replaceWith(wrapper);
    wrapper.append(label, button, restore);
    links.set(key, { edit: button, set });
    reflect(key);
  }
  function endpoint(input: HTMLInputElement) {
    const error = endpointError(target, input.valueAsNumber);
    input.setCustomValidity(error);
    if (error) {
      hint.textContent = error;
      return;
    }
    rangeHint(target);
    editor.apply();
  }
  for (const input of [from, to]) {
    input.oninput = () => endpoint(input);
    const label = input.labels![0]!;
    label.after(resetButton(input.id, label.textContent!.trim(), () => {
      if (input.valueAsNumber === Number(input.defaultValue)) return;
      input.value = input.defaultValue;
      endpoint(input);
    }));
    input.onblur = () => {
      if (input.validity.valid) return;
      input.setCustomValidity("");
      input.value = input === from ? field(target).value : String(ramps[target]?.to ?? to.defaultValue);
    };
  }
  root.querySelector<HTMLButtonElement>("#curveSwap")!.onclick = () => {
    [from.value, to.value] = [to.value, from.value];
    endpoint(from);
  };
  remove.onclick = () => {
    clearCurve(target);
    open(target);
    change(target);
  };
  done.onclick = close;
  root.onkeydown = (event) => { if (event.key === "Escape") close(); };
  return {
    parse,
    setStart(key: Quantity, value: number) {
      links.get(key)!.set(value, ramps[key]);
    },
    get ramps() { return ramps; },
    snapshot(): Saved {
      const snapshot: Saved = { ...ramps };
      for (const key of Object.keys(ramps) as Quantity[]) {
        const slider = field(key), ramp = ramps[key]!;
        const sliderFrom = Number(slider.min) === ramp.to ? Number(slider.max) : Number(slider.min);
        if (sliderFrom !== slider.valueAsNumber) snapshot[key] = { ...ramp, sliderFrom };
      }
      return snapshot;
    },
    restore(value: Saved = {}, starts?: Map<string, number>) {
      close();
      ramps = {};
      for (const key of keys) {
        const ramp = value[key];
        if (ramp) ramps[key] = { curve: ramp.curve, to: ramp.to };
        links.get(key)!.set(starts?.get(key) ?? Number(field(key).defaultValue), ramp);
        reflect(key);
      }
    },
  };
}
