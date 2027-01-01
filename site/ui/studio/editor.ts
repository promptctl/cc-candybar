import type { Curve } from "./easing";
import { curveEditor } from "./curve";
import type { Control, Ramp, Range } from "./instrument";
import { snap } from "./settings";
import { icon } from "./ui";

const layout = `
  <div class="curve-head">
    <div class="curve-title">
      <span>Motion curve</span>
      <h2 id="curveControl" tabindex="-1" autofocus></h2>
    </div>
    <div class="curve-ends">
      <label>From<input type="number" required aria-label="From"><span></span></label>
      <button id="curveSwap" title="Swap values" aria-label="Swap values">
        <svg width="20" height="20" viewBox="0 0 24 24" aria-hidden="true"><path d="M3 8h17l-4-4M21 16H4l4 4"/></svg>
      </button>
      <label>To<input type="number" required aria-label="To"><span></span></label>
    </div>
    <button id="curveClose" title="Close" aria-label="Close"></button>
  </div>
  <div class="curve-workspace">
    <div class="curve-shape">
      <div class="curve-caption">
        <div><strong id="curvePreset"></strong><span id="curveKind"></span></div>
        <button id="curveReset">Reset curve</button>
      </div>
      <canvas id="curveGraph" width="1008" height="1008" aria-label="Easing over time"></canvas>
    </div>
    <div class="curve-panels" role="group" aria-label="Editor view">
      <button aria-pressed="true" aria-controls="curveChoices">Presets</button>
      <button aria-pressed="false" aria-controls="curveParameters">Parameters</button>
    </div>
    <div id="curveParameters"></div>
    <div class="curve-gallery">
      <div id="curveFamilies" role="group" aria-label="Curve family"></div>
      <div id="curveChoices" role="group" aria-label="Curve presets"></div>
    </div>
  </div>
  <div class="curve-foot">
    <button id="curveRemove">Remove curve</button>
    <button id="curveCancel">Cancel</button>
    <button id="curveDone">Done</button>
  </div>`;

// [LAW:single-enforcer] Typed values use exactly the same grid as the instrument's slider.
function endpoints(
  dialog: HTMLDialogElement,
  control: Control & Range,
  start: number,
  ramp?: Ramp,
) {
  function endpoint(name: string, value: number) {
    const input = dialog.querySelector<HTMLInputElement>(`input[aria-label="${name}"]`)!;
    input.min = String(control.min);
    input.max = String(control.max);
    input.step = String(control.step);
    input.valueAsNumber = snap(control, value);
    input.nextElementSibling!.textContent = control.unit;
    input.onchange = () => {
      if (input.value) input.valueAsNumber = snap(control, input.valueAsNumber);
    };
    return input;
  }
  const { min, max, to: target } = control;
  const from = endpoint("From", start);
  const other = start > (min + max) / 2 ? min : max;
  const to = endpoint("To", ramp?.to ?? (target === start ? other : (target ?? other)));
  dialog.querySelector<HTMLButtonElement>("#curveSwap")!.onclick = () => {
    [from.value, to.value] = [to.value, from.value];
  };
  return { from, to };
}

export function editCurve(
  control: Control & Range,
  start: number,
  ramp: Ramp | undefined,
  apply: (start: number, ramp: Ramp | undefined) => void,
): void {
  const { dialog, draft, button, remove, fields } = openEditor(control.label, ramp?.curve, {
    control,
    start,
    ramp,
  });
  const { from, to } = fields!;
  remove.onclick = () => {
    if (!from.reportValidity()) return;
    dialog.close();
    apply(from.valueAsNumber, undefined);
  };
  button("Done").onclick = () => {
    if (!from.reportValidity() || !to.reportValidity()) return;
    dialog.close();
    apply(from.valueAsNumber, { curve: draft(), to: to.valueAsNumber });
  };
}

export function editShape(curve: Curve, accept: (curve: Curve) => void) {
  const { dialog, draft, button } = openEditor("Shared easing", curve);
  button("Done").onclick = () => {
    dialog.close();
    accept(draft());
  };
}
function openEditor(
  title: string,
  initial?: Curve,
  params?: { control: Control & Range; start: number; ramp?: Ramp },
) {
  const dialog = document.createElement("dialog");
  dialog.className = "curve-dialog";
  dialog.setAttribute("aria-labelledby", "curveControl");
  dialog.innerHTML = layout;
  dialog.querySelector("#curveControl")!.textContent = title;
  const panels = dialog.querySelectorAll<HTMLButtonElement>(".curve-panels button");
  for (const panel of panels)
    panel.onclick = () => {
      for (const option of panels) option.ariaPressed = String(panel === option);
    };
  const fields = params && endpoints(dialog, params.control, params.start, params.ramp);
  if (!params) dialog.querySelector(".curve-ends")!.remove();
  const button = (id: string) => dialog.querySelector<HTMLButtonElement>("#curve" + id)!;
  const remove = button("Remove");
  remove.hidden = !params?.ramp;
  button("Close").append(icon("close"));
  button("Cancel").onclick = button("Close").onclick = () => dialog.close();
  dialog.onclose = () => dialog.remove();

  document.body.append(dialog);
  dialog.showModal();
  const graph = curveEditor(dialog, () => {});
  graph.show(initial);
  return { dialog, draft: graph.read, button, remove, fields };
}
