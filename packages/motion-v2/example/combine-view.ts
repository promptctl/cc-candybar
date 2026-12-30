import { area, intersectRegions } from "@promptctl/candymotion";
import { pairs, panePair } from "./glasswing-combine.js";
import { mark, outline, showControls } from "./glasswing-view.js";

function mount(doc: Document) {
  const frame = Symbol("combined glass");
  const loading = doc.querySelector<HTMLElement>("#loading")!;
  const design = doc.querySelector<HTMLSelectElement>("#design")!;
  const reorder = doc.querySelector<HTMLButtonElement>("#reverse")!;
  const left = doc.querySelector<SVGPathElement>("#left")!;
  const right = doc.querySelector<SVGPathElement>("#right")!;
  const sheet = doc.querySelector<SVGPathElement>("#sheet")!;
  const samples = doc.querySelector<SVGGElement>("#samples")!;
  const size = doc.querySelector<HTMLOutputElement>("#area")!;
  const status = doc.querySelector<HTMLElement>("#status")!;
  const printer = doc.querySelector<HTMLElement>("#origins")!;
  let reverse = false;

  function render() {
    const key = pairs.find((choice) => choice.key === design.value)!.key;
    const input = panePair(frame, key, { reverse });
    const reading = intersectRegions(input.left, input.right);
    const selected = reading.kind === "overlap" ? reading.material : undefined;
    left.setAttribute("d", outline(input.left));
    right.setAttribute("d", outline(input.right));
    sheet.setAttribute("d", selected ? outline(selected.region) : "");
    size.value = String(selected ? area(selected.region) : 0);
    status.textContent = selected
      ? "Common glass"
      : reading.kind === "touching"
        ? "The panes touch with zero area."
        : "The panes are apart.";
    const point = input.mark;
    const origins = selected?.originsAt(point) ?? [];
    printer.textContent = origins.length
      ? Array.from(new Set(origins.map(({ operand }) => operand)), (operand) =>
          operand === "left" ? "Pane A" : "Pane B",
        ).join(" and ")
      : "No retained rim at the mark.";
    const notes: SVGElement[] = [];
    for (const { edge, operand } of origins)
      notes.push(
        mark(doc, "line", "source " + operand, {
          x1: edge.start.x,
          y1: edge.start.y,
          x2: edge.end.x,
          y2: edge.end.y,
        }),
      );
    notes.push(
      mark(doc, "circle", "printer", { cx: point.x, cy: point.y, r: 0.085 }),
    );
    samples.replaceChildren(...notes);
  }

  design.replaceChildren(
    ...pairs.map(({ key, label }) => {
      const option = doc.createElement("option");
      option.textContent = label;
      option.value = key;
      return option;
    }),
  );
  design.addEventListener("change", render);
  reorder.addEventListener("click", () => {
    reverse = !reverse;
    reorder.setAttribute("aria-pressed", String(reverse));
    render();
  });
  showControls(loading, [design, reorder], render);
}

if (typeof document !== "undefined") mount(document);
