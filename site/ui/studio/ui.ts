export const $ = <T extends HTMLElement = HTMLElement>(
  query: string,
  within: ParentNode = document,
) => within.querySelector<T>(query)!;
export const btn = (id: string) => $<HTMLButtonElement>("#" + id);
export const input = (id: string) => $<HTMLInputElement>("#" + id);
export function el<T extends keyof HTMLElementTagNameMap>(tag: T, style = "", text = "") {
  const n = document.createElement(tag);
  n.className = style;
  n.textContent = text;
  return n;
}
const glyphs: Record<string, string> = {
  code: "m7 6-5 6 5 6m10-12 5 6-5 6m-3-15-4 18",
  folder: "M2 6q0-2 2-2h5l3 3h8q2 0 2 2v9q0 2-2 2H4q-2 0-2-2z",
  save: "M4 3h12l4 4v14H4zM8 21v-8h8v8M9 3v5h6V3",
  undo: "M4 11h10a6 6 0 0 1 6 6v1M9 6l-5 5 5 5",
  redo: "M20 11H10a6 6 0 0 0-6 6v1m11-12 5 5-5 5",
  expand: "M8 4H4v4m12-4h4v4m0 8v4h-4M4 16v4h4",
  exit: "M4 8h4V4m8 0v4h4m0 8h-4v4M8 20v-4H4",
  download: "M12 2v13m-5-5 5 5 5-5M3 16v4h18v-4",
  upload: "M12 16V3m-5 5 5-5 5 5M3 16v4h18v-4",
  play: "M6 4l14 8-14 8z",
  pause: "M8 5v14M16 5v14",
  step: "M4 5l11 7-11 7zM19 5v14",
  replay: "M4 10a8.5 8.5 0 1 1 1 6M4 4v6h6",
  reset: "M4 10a8.5 8.5 0 1 1 1 6M4 4v6h6",
  repeat: "M3 11V9a3 3 0 0 1 3-3h14l-3-3m3 3-3 3m4 4v2a3 3 0 0 1-3 3H4l3 3m-3-3 3-3",
  pin: "M9 3h9M10 3l-1 7-4 3h15l-4-3-1-7m-3 10v8",
  dice: "M6 3h12q3 0 3 3v12q0 3-3 3H6q-3 0-3-3V6q0-3 3-3M8 8h.25M16 8h.25M12 12h.25M8 16h.25M16 16h.25",
  shuffle: "M3 6h2c7 0 7 12 14 12h2l-3-3m3 3-3 3M3 18h2q3 0 5-3m4-6q2-3 5-3h2l-3-3m3 3-3 3",
  close: "M5 5l14 14M19 5 5 19",
  copy: "M9 9h12v12H9zM5 15H3V3h12v2",
  lock: "M5 10h14v11H5zM8 10V7a4 4 0 1 1 8 0v3M12 14v3",
  unlock: "M5 10h14v11H5zM8 10V7a4 4 0 0 1 7.9-1",
  curve: "M2 18C13 18 9 6 22 6M2 18v-4m20-8v4",
  arrow: "M4 12h16m-6-6 6 6-6 6",
  add: "M4 12h16M12 4v16",
};
export function icon(name: string) {
  const ns = "http://www.w3.org/2000/svg",
    s = document.createElementNS(ns, "svg"),
    p = document.createElementNS(ns, "path");
  s.setAttribute("aria-hidden", "true");
  s.setAttribute("viewBox", "0 0 24 24");
  p.setAttribute("d", glyphs[name]!);
  s.append(p);
  return s;
}
export function button(label: string, run: () => void, style = "", image = "") {
  const n = el("button", style);
  if (image) n.append(icon(image));
  if (!style.includes("bare")) n.append(label);
  n.title = label;
  n.setAttribute("aria-label", label);
  n.onclick = run;
  return n;
}
export { fill } from "./slider";
export function tell(text: string) {
  const box = $("#toast");
  box.hidden = false;
  box.textContent = text;
  box.getAnimations().forEach((a) => a.cancel());
  box.animate([{ opacity: 1, offset: 0 }, { opacity: 1, offset: 0.8 }, { opacity: 0 }], {
    duration: 2900,
  }).onfinish = () => {
    box.hidden = true;
  };
}
export function download(name: string, url: string) {
  const a = el("a");
  a.download = name;
  a.href = url;
  a.click();
}
export function stage(canvas: HTMLCanvasElement) {
  const ctx = canvas.getContext("2d")!,
    scale = canvas.width / 1000;
  ctx.setTransform(scale, 0, 0, scale, 0, 0);
  return ctx;
}
export function paint(
  ctx: CanvasRenderingContext2D,
  scene: import("./instrument").Scene,
  frame: import("./instrument").Frame,
) {
  ctx.save();
  ctx.fillStyle = "#10111a";
  ctx.fillRect(0, 0, 1000, 640);
  ctx.fillStyle = "#ffffff13";
  for (let x = 0; x < 1000; x += 32)
    for (let y = 0; y < 640; y += 32) ctx.fillRect(x + 4, y + 4, 1.6, 1.6);
  const measurements = scene.draw(ctx, frame);
  ctx.restore();
  return measurements;
}
