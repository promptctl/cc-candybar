import type { Region, RimEdge } from "@promptctl/candymotion";

export function outline(region: Region<symbol>) {
  return region.contours
    .map(
      (loop) => "M " + loop.map(({ x, y }) => `${x} ${y}`).join(" L ") + " Z",
    )
    .join(" ");
}

export function mark<T extends keyof SVGElementTagNameMap>(
  doc: Document,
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

export function drawRim(
  doc: Document,
  kind: string,
  { start, end }: RimEdge<symbol>,
) {
  return mark(doc, "line", kind, {
    x1: start.x,
    y1: start.y,
    x2: end.x,
    y2: end.y,
  });
}

// A page can own its controls only after it can render their selected data.
export function showControls(
  loading: HTMLElement,
  controls: ReadonlyArray<HTMLButtonElement | HTMLSelectElement>,
  render: () => void,
) {
  render();
  for (const control of controls) control.disabled = false;
  loading.hidden = true;
}
