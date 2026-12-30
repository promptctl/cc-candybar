import { firstExit } from "@promptctl/candymotion";
import { pane, shoulder } from "./glasswing-pane.js";
import { mark, outline, showControls } from "./glasswing-view.js";

const paths = [
  { label: "Through the aperture", x: 0.25, y: 2, direction: [1, 0] },
  { label: "Grazing the corner", x: 0.5, y: 1.5, direction: [1, -1] },
  { label: "Along the aperture rim", x: 0.25, y: 1, direction: [1, 0] },
  { label: "Along the shoulder", x: 0.5, y: 2, direction: [1, 0] },
] as const;

function mount(doc: Document) {
  const frame = Symbol("material ray");
  const loading = doc.querySelector<HTMLElement>("#loading")!;
  const material = doc.querySelector<HTMLSelectElement>("#material")!;
  const path = doc.querySelector<HTMLSelectElement>("#path")!;
  const reach = doc.querySelector<HTMLSelectElement>("#reach")!;
  const reorder = doc.querySelector<HTMLButtonElement>("#reverse")!;
  const glass = doc.querySelector<SVGPathElement>(".glass")!;
  const overlays = doc.querySelector<SVGGElement>("#ray")!;
  const distance = doc.querySelector<HTMLOutputElement>("#distance")!;
  function prepare(reverse: boolean) {
    const panel = pane(frame, { reverse });
    return {
      at: panel.at,
      shapes: new Map([
        ["ring", panel.shape],
        ["solid", panel.solid()],
        ["step", shoulder(frame, panel.at, reverse)],
      ]),
    };
  }

  let reverse = false;
  let scene = prepare(reverse);

  function render() {
    const region = scene.shapes.get(material.value)!;
    const { x, y, direction } = paths[path.selectedIndex]!;
    const units = Number(reach.value);
    const length = Math.hypot(...direction);
    const hit = firstExit(region, scene.at(x, y), direction, units);
    const end = hit?.point ?? {
      x: x + (units * direction[0]) / length,
      y: y + (units * direction[1]) / length,
    };
    const elements = [
      mark(doc, "line", "beam", { x1: x, y1: y, x2: end.x, y2: end.y }),
      mark(doc, "circle", "probe", { cx: x, cy: y, r: 0.075 }),
    ];
    if (hit) {
      for (const { start, end } of hit.point.edges)
        elements.push(
          mark(doc, "line", "rim", {
            x1: start.x,
            y1: start.y,
            x2: end.x,
            y2: end.y,
          }),
        );
      elements.push(
        mark(doc, "circle", "exit", { cx: end.x, cy: end.y, r: 0.085 }),
      );
    }
    glass.setAttribute("d", outline(region));
    overlays.replaceChildren(...elements);
    distance.value = hit
      ? String(Number(hit.distance.toFixed(6)))
      : "No exit in reach";
  }

  path.replaceChildren(
    ...paths.map(({ label }) => {
      const option = doc.createElement("option");
      option.textContent = label;
      return option;
    }),
  );
  for (const select of [material, path, reach])
    select.addEventListener("change", render);
  reorder.addEventListener("click", () => {
    reverse = !reverse;
    reorder.setAttribute("aria-pressed", String(reverse));
    scene = prepare(reverse);
    render();
  });
  showControls(loading, [material, path, reach, reorder], render);
}

if (typeof document !== "undefined") mount(document);
