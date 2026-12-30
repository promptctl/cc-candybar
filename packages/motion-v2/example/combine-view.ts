import { area, intersectRegions, uniteRegions } from "@promptctl/candymotion";
import { pairs, panePair } from "./glasswing-combine.js";
import { drawRim, mark, outline, showControls } from "./glasswing-view.js";

function mount(doc: Document) {
  const frame = Symbol("combined glass");
  const loading = doc.querySelector<HTMLElement>("#loading")!;
  const design = doc.querySelector<HTMLSelectElement>("#design")!;
  const operation = doc.querySelector<HTMLSelectElement>("#operation")!;
  const reorder = doc.querySelector<HTMLButtonElement>("#reverse")!;
  const left = doc.querySelector<SVGPathElement>("#left")!;
  const right = doc.querySelector<SVGPathElement>("#right")!;
  const sheet = doc.querySelector<SVGPathElement>("#sheet")!;
  const samples = doc.querySelector<SVGGElement>("#samples")!;
  const size = doc.querySelector<HTMLOutputElement>("#area")!;
  const status = doc.querySelector<HTMLElement>("#status")!;
  const printer = doc.querySelector<HTMLElement>("#origins")!;
  let reverse = false;

  design.replaceChildren(
    ...pairs.map(({ key, label }) => {
      const option = doc.createElement("option");
      option.textContent = label;
      option.value = key;
      return option;
    }),
  );

  function capturePanes() {
    const key = pairs.find((choice) => choice.key === design.value)!.key;
    return panePair(frame, key, { reverse });
  }
  let input = capturePanes();

  function prepare() {
    const joining = operation.value === "union";
    const reading = joining
      ? undefined
      : intersectRegions(input.left, input.right);
    const selected = joining
      ? uniteRegions(input.left, input.right)
      : reading?.kind === "overlap"
        ? reading.material
        : undefined;
    return {
      input,
      selected,
      area: selected ? area(selected.region) : 0,
      status: selected
        ? joining
          ? "Glass in either pane"
          : "Common glass"
        : reading?.kind === "touching"
          ? "The panes touch with zero area."
          : "The panes are apart.",
    };
  }

  function render() {
    let next: ReturnType<typeof prepare>;
    try {
      next = prepare();
    } catch (error) {
      if (!(error instanceof RangeError)) throw error;
      status.textContent = "This outline pinches. Previous glass retained.";
      return;
    }
    const { input, selected } = next;
    left.setAttribute("d", outline(input.left));
    right.setAttribute("d", outline(input.right));
    sheet.setAttribute("d", selected ? outline(selected.region) : "");
    size.value = String(next.area);
    status.textContent = next.status;
    const point = input.mark;
    const origins = selected?.originsAt(point) ?? [];
    const selectedSources = new Set(origins.map(({ operand }) => operand));
    const names = [
      ...(selectedSources.has("left") ? ["Pane A"] : []),
      ...(selectedSources.has("right") ? ["Pane B"] : []),
    ];
    printer.textContent = names.join(" and ") || "No retained rim at the mark.";
    const notes: SVGElement[] = [];
    for (const { edge, operand } of origins)
      notes.push(drawRim(doc, "source " + operand, edge));
    notes.push(
      mark(doc, "circle", "printer", { cx: point.x, cy: point.y, r: 0.085 }),
    );
    samples.replaceChildren(...notes);
  }

  function replacePanes() {
    input = capturePanes();
    render();
  }

  design.addEventListener("change", replacePanes);
  operation.addEventListener("change", render);
  reorder.addEventListener("click", () => {
    reverse = !reverse;
    reorder.setAttribute("aria-pressed", String(reverse));
    replacePanes();
  });
  showControls(loading, [design, operation, reorder], render);
}

if (typeof document !== "undefined") mount(document);
