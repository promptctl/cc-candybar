import { evaluate, type Curve } from "./easing";
import { curveName, families, favorites, library } from "./curve-library";

// Keep the dashed guides aligned across the mixed Favorites grid.
// Only the biggest bounces need extra headroom.
export function preview(button: HTMLButtonElement, curve: Curve) {
  const ns = "http://www.w3.org/2000/svg";
  const graph = document.createElementNS(ns, "svg");
  graph.setAttribute("aria-hidden", "true");
  graph.setAttribute("viewBox", "0 0 100 56");
  graph.setAttribute("preserveAspectRatio", "none");
  graph.setAttribute("fill", "none");
  graph.setAttribute("stroke", "currentColor");
  graph.setAttribute("stroke-linecap", "round");
  graph.setAttribute("stroke-linejoin", "round");
  const values = Array.from({ length: 121 }, (_, i) => evaluate(curve, i / 120));
  const scale = Math.min(33, 45 / Math.max(...values));
  const guides = document.createElementNS(ns, "path");
  guides.setAttribute("d", "M2 48H98 M2 " + (48 - scale) + "H98");
  const path = document.createElementNS(ns, "polyline");
  // The dot and the trace use the same samples, equally spaced in time.
  const points = values.map((value, i) => ({ x: 7 + 86 * i / 120, y: 48 - scale * value }));
  path.setAttribute("points", points.map(({ x, y }) => x.toFixed(2) + "," + y.toFixed(2)).join(" "));
  graph.append(guides, path);
  button.prepend(graph);

  if (matchMedia("(prefers-reduced-motion: reduce)").matches) return;
  const dot = document.createElementNS(ns, "circle");
  dot.setAttribute("r", "3");
  graph.append(dot);
  function play() {
    dot.animate(points.map(({ x, y }) => ({ transform: "translate(" + x + "px," + y + "px)", opacity: 1 })),
      { duration: 1000 });
  }
  button.onpointerenter = play;
  button.onfocus = play;
}

export function presetGallery(root: HTMLElement, choose: (curve: Curve) => void) {
  const heading = root.querySelector<HTMLElement>("#curvePreset")!;
  const filters = root.querySelector<HTMLElement>("#curveFamilies")!;
  const grid = root.querySelector<HTMLElement>("#curveChoices")!;
  const cards = new Map<string, HTMLButtonElement>();
  for (const [name, curve] of Object.entries(library)) {
    const button = document.createElement("button");
    button.textContent = name;
    button.ariaPressed = "false";
    button.onclick = () => choose(curve);
    preview(button, curve);
    cards.set(name, button);
  }
  // Each preset owns one button. Moving it between families preserves
  // its selected state without keeping two copies in sync.
  function group(label: string, presets: string[]) {
    const family = document.createElement("button");
    family.textContent = label;
    function browse() {
      for (const filter of filters.children) filter.ariaPressed = String(filter === family);
      grid.replaceChildren(...presets.map((name) => cards.get(name)!));
    }
    family.onclick = browse;
    filters.append(family);
    return { presets, browse };
  }
  const picks = group("Favorites", favorites);
  const groups = [picks, ...Object.entries(families).map(([label, curves]) => group(label, Object.keys(curves)))];
  let selected: HTMLButtonElement | undefined;
  function select(curve?: Curve) {
    const name = curve ? curveName(curve) : "No easing";
    heading.textContent = name;
    if (selected) selected.ariaPressed = "false";
    selected = cards.get(name);
    if (selected) selected.ariaPressed = "true";
    return name;
  }
  function open(curve?: Curve) {
    const name = select(curve);
    const current = groups.find(({ presets }) => presets.includes(name));
    (current ?? picks).browse();
  }
  return { open, select };
}
