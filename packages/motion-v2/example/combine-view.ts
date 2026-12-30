import { createWorld } from "@promptctl/candymotion";
import { pairs, panePair } from "./glasswing-combine.js";
import {
  installLayout,
  type LayoutRequest,
  type PaneOperation,
} from "./glasswing-layout.js";
import { drawRim, mark, outline, showControls } from "./glasswing-view.js";
import { result } from "./result.js";

const materialNames: Record<PaneOperation, string> = {
  intersection: "Common glass",
  union: "Glass in either pane",
  difference: "Glass left after cutting",
};

function mount(doc: Document) {
  const frame = Symbol("combined glass");
  const main = doc.querySelector<HTMLElement>("main")!;
  const loading = doc.querySelector<HTMLElement>("#loading")!;
  const design = doc.querySelector<HTMLSelectElement>("#design")!;
  const operation = doc.querySelector<HTMLSelectElement>("#operation")!;
  const probe = doc.querySelector<HTMLSelectElement>("#probe")!;
  const choice = doc.querySelector<HTMLElement>("#probe-choice")!;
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
    const key = pairs.find((pair) => pair.key === design.value)!.key;
    return panePair(frame, key, { reverse });
  }
  let input = capturePanes();

  function markOptions() {
    choice.hidden = input.marks.length < 2;
    probe.replaceChildren(
      ...input.marks.map(({ label }) => {
        const option = doc.createElement("option");
        option.textContent = label;
        return option;
      }),
    );
  }
  markOptions();

  function request(): LayoutRequest<typeof frame> {
    const mode = operation.value;
    if (mode !== "intersection" && mode !== "union" && mode !== "difference")
      throw new RangeError("choose a material operation");
    return {
      left: input.left,
      right: input.right,
      operation: mode,
      mark: input.marks[probe.selectedIndex]!.at,
    };
  }
  const world = createWorld(Symbol("installed pane layout"));
  const [ref] = result(
    world.edit((draft) => [installLayout(draft, request())] as const),
  );

  function render() {
    const reading = result(world.read(ref));
    const { request } = reading;
    const selected = reading.kind === "material" ? reading.material : undefined;
    main.dataset.revision = String(world.revision);
    left.setAttribute("d", outline(request.left));
    right.setAttribute("d", outline(request.right));
    sheet.setAttribute("d", selected ? outline(selected.region) : "");
    size.value = String(reading.kind === "material" ? reading.area : 0);
    status.textContent =
      reading.kind === "material"
        ? materialNames[request.operation]
        : reading.kind === "touching"
          ? "The panes touch with zero area."
          : reading.kind === "disjoint"
            ? "The panes are apart."
            : "All glass was cut away.";
    const point = request.mark;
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

  function chooseMaterial() {
    const attempt = world.set(ref, request());
    if (attempt.accepted) render();
    else status.textContent = "This outline pinches. Previous glass retained.";
  }

  function replacePanes() {
    const markName = probe.value;
    input = capturePanes();
    markOptions();
    if (input.marks.some(({ label }) => label === markName))
      probe.value = markName;
    chooseMaterial();
  }

  design.addEventListener("change", replacePanes);
  operation.addEventListener("change", chooseMaterial);
  probe.addEventListener("change", chooseMaterial);
  reorder.addEventListener("click", () => {
    reverse = !reverse;
    reorder.setAttribute("aria-pressed", String(reverse));
    replacePanes();
  });
  showControls(loading, [design, operation, probe, reorder], render);
}

if (typeof document !== "undefined") mount(document);
