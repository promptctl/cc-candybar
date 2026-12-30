import { nearest } from "@promptctl/candymotion";
import { pane, probes } from "./glasswing-pane.js";
import { mark, outline } from "./glasswing-svg.js";

function drawStudy(doc: Document) {
  const frame = Symbol("glasswing pane");
  const loading = doc.querySelector<HTMLElement>("#loading")!;
  let reversed = false;
  let glass = pane(frame, { reverse: reversed });
  const choices = doc.querySelector<HTMLSelectElement>("#probe")!;
  const reverse = doc.querySelector<HTMLButtonElement>("#reverse")!;
  const shape = doc.querySelector<SVGPathElement>(".glass")!;
  const probe = doc.querySelector<SVGCircleElement>(".probe")!;
  const rims = doc.querySelector<SVGGElement>("#rims")!;
  const distances = doc.querySelector<SVGGElement>("#distances")!;
  const marks = doc.querySelector<SVGGElement>("#marks")!;
  const distance = doc.querySelector<HTMLOutputElement>("#distance")!;
  const positions = doc.querySelector<HTMLElement>("#positions")!;
  const edgeCount = doc.querySelector<HTMLElement>("#edges")!;

  function redrawOutline() {
    shape.setAttribute("d", outline(glass.shape));
  }

  function render() {
    const p = probes[choices.selectedIndex];
    if (!p) return;
    const query = glass.at(p.x, p.y);
    const reading = nearest(glass.shape, query);
    const walls = reading.points.flatMap((hit) => hit.edges);
    rims.replaceChildren(
      ...walls.map(({ start, end }) =>
        mark(doc, "line", "segment", {
          x1: start.x,
          y1: start.y,
          x2: end.x,
          y2: end.y,
        }),
      ),
    );
    distances.replaceChildren(
      ...reading.points.map(({ x, y }) =>
        mark(doc, "line", "guide", { x1: query.x, y1: query.y, x2: x, y2: y }),
      ),
    );
    marks.replaceChildren(
      ...reading.points.map(({ x, y }) =>
        mark(doc, "circle", "witness", { cx: x, cy: y, r: 0.064 }),
      ),
    );
    probe.setAttribute("cx", String(query.x));
    probe.setAttribute("cy", String(query.y));
    distance.value = String(reading.signed);
    positions.textContent = String(reading.points.length);
    edgeCount.textContent = String(walls.length);
  }

  choices.replaceChildren(
    ...probes.map(({ label }) => {
      const option = doc.createElement("option");
      option.textContent = label;
      return option;
    }),
  );
  choices.addEventListener("change", render);
  reverse.addEventListener("click", () => {
    reversed = !reversed;
    reverse.setAttribute("aria-pressed", String(reversed));
    glass = pane(frame, { reverse: reversed });
    redrawOutline();
    render();
  });
  redrawOutline();
  render();
  choices.disabled = false;
  reverse.disabled = false;
  loading.hidden = true;
}

if (typeof document !== "undefined") drawStudy(document);
