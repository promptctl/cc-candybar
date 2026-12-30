import { footprintCoverage } from "@promptctl/candymotion";
import {
  aperture,
  duplicateShutter,
  leftShutter,
  permitsPassage,
  rightShutter,
  trials,
} from "./glasswing-shutters.js";
import { outline, showControls } from "./glasswing-view.js";

function mount(doc: Document) {
  const frame = Symbol("footprint view");
  const loading = doc.querySelector<HTMLElement>("#loading")!;
  const trial = doc.querySelector<HTMLSelectElement>("#trial")!;
  const ends = doc.querySelector<HTMLFieldSetElement>("#ends")!;
  const left = doc.querySelector<HTMLInputElement>("#left")!;
  const right = doc.querySelector<HTMLInputElement>("#right")!;
  const duplicate = doc.querySelector<HTMLInputElement>("#duplicate")!;
  const touching = doc.querySelector<HTMLInputElement>("#touch")!;
  const reverse = doc.querySelector<HTMLButtonElement>("#reverse")!;
  const area = doc.querySelector<HTMLOutputElement>("#area")!;
  const permission = doc.querySelector<HTMLOutputElement>("#permission")!;
  const names = doc.querySelector<HTMLElement>("#names")!;
  const contact = doc.querySelector<HTMLElement>("#contact")!;
  const wing = doc.querySelector<SVGPathElement>("#wing")!;
  const clip = doc.querySelector<SVGPathElement>("#clip")!;
  const mask = doc.querySelector<SVGGElement>("#mask")!;
  const shutters = doc.querySelector<SVGGElement>("#shutters")!;

  trial.replaceChildren(
    ...trials.map(({ id, label }) => {
      const option = doc.createElement("option");
      option.value = id;
      option.textContent = label;
      return option;
    }),
  );
  let reversed = false;
  function selectedTrial() {
    return trials.find(({ id }) => trial.value === id)!.id;
  }
  function captureTrial() {
    const { footprint, obstacles } = aperture(frame, selectedTrial(), {
      reverse: reversed,
    });
    return {
      footprint,
      outline: outline(footprint),
      obstacles: obstacles.map(({ id, region }) => ({
        id,
        region,
        outline: outline(region),
      })),
    };
  }
  let scene = captureTrial();
  let coverage: ReturnType<typeof footprintCoverage<typeof frame, symbol>>;

  function path(d: string, role: string) {
    const element = doc.createElementNS("http://www.w3.org/2000/svg", "path");
    element.setAttribute("d", d);
    element.setAttribute("class", role);
    return element;
  }

  function paintPermission() {
    const permitted = permitsPassage(
      coverage,
      touching.checked ? "hold" : "allow",
    );
    permission.value = permitted ? "Clear" : "Blocked";
  }
  function labels(ids: readonly symbol[]) {
    return ids.map((id) => id.description).join(", ") || "None";
  }
  function render() {
    const showingEnds = selectedTrial() === "ends";
    ends.hidden = !showingEnds;
    const selected = showingEnds
      ? scene.obstacles.filter(({ id }) =>
          id === leftShutter
            ? left.checked
            : id === rightShutter
              ? right.checked
              : id === duplicateShutter && duplicate.checked,
        )
      : scene.obstacles;
    coverage = footprintCoverage(scene.footprint, selected);
    wing.setAttribute("d", scene.outline);
    clip.setAttribute("d", scene.outline);
    mask.replaceChildren(
      ...selected.map(({ outline }) => path(outline, "cover")),
    );
    shutters.replaceChildren(
      ...selected.map(({ outline, id }) => {
        const status = coverage.overlapping.includes(id)
          ? "overlap"
          : coverage.touching.includes(id)
            ? "touch"
            : "free";
        return path(outline, "shutter " + status);
      }),
    );
    area.value = String(coverage.blockedArea());
    names.textContent = labels(coverage.overlapping);
    contact.textContent = labels(coverage.touching);
    paintPermission();
  }
  function capture() {
    scene = captureTrial();
    render();
  }
  trial.addEventListener("change", capture);
  for (const control of [left, right, duplicate])
    control.addEventListener("change", render);
  touching.addEventListener("change", paintPermission);
  reverse.addEventListener("click", () => {
    reversed = !reversed;
    reverse.setAttribute("aria-pressed", String(reversed));
    capture();
  });
  showControls(
    loading,
    [trial, left, right, duplicate, touching, reverse],
    render,
  );
}

if (typeof document !== "undefined") mount(document);
