import { nearest } from "@promptctl/candymotion";
import { pane, probes } from "./glasswing-pane.js";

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

  function mark<T extends keyof SVGElementTagNameMap>(
    name: T,
    kind: string,
    fields: Record<string, number>,
  ) {
    const element = doc.createElementNS("http://www.w3.org/2000/svg", name);
    element.setAttribute("class", kind);
    for (const [field, value] of Object.entries(fields))
      element.setAttribute(field, String(value));
    return element;
  }

  function outline() {
    const path = glass.shape.contours
      .map(
        (loop) => "M " + loop.map(({ x, y }) => `${x} ${y}`).join(" L ") + " Z",
      )
      .join(" ");
    shape.setAttribute("d", path);
  }

  function render() {
    const p = probes[choices.selectedIndex];
    if (!p) return;
    const query = glass.at(p.x, p.y);
    const reading = nearest(glass.shape, query);
    const walls = reading.points.flatMap((hit) => hit.edges);
    rims.replaceChildren(
      ...walls.map(({ start, end }) =>
        mark("line", "segment", {
          x1: start.x,
          y1: start.y,
          x2: end.x,
          y2: end.y,
        }),
      ),
    );
    distances.replaceChildren(
      ...reading.points.map(({ x, y }) =>
        mark("line", "guide", { x1: query.x, y1: query.y, x2: x, y2: y }),
      ),
    );
    marks.replaceChildren(
      ...reading.points.map(({ x, y }) =>
        mark("circle", "witness", { cx: x, cy: y, r: 0.064 }),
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
    outline();
    render();
  });
  outline();
  render();
  choices.disabled = false;
  reverse.disabled = false;
  loading.hidden = true;
}

if (typeof document !== "undefined") drawStudy(document);
