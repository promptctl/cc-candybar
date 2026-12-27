import type { Glyph, Rect } from "../render/picture.js";

export function texture(root: HTMLElement, width: number, height: number) {
  const canvas = root.ownerDocument.createElement("canvas");
  const scale = root.ownerDocument.defaultView!.devicePixelRatio;
  canvas.width = Math.max(1, Math.ceil(width * scale));
  canvas.height = Math.max(1, Math.ceil(height * scale));
  const pen = canvas.getContext("2d");
  if (!pen) throw Error("Cannot inscribe Motion material");
  pen.scale(canvas.width / width, canvas.height / height);
  pen.textBaseline = "middle";
  return pen;
}

export function typeface(root: HTMLElement) {
  const { fontFamily, fontSize } =
    root.ownerDocument.defaultView!.getComputedStyle(root);
  return fontSize + " " + fontFamily;
}

// The advance belongs to the fitted cell, including when an emoji uses a fallback font.
export function letter(
  pen: CanvasRenderingContext2D,
  font: string,
  glyph: Glyph,
  { x, y, w, h }: Rect,
  text = glyph.text,
) {
  const { run } = glyph;
  const attrs = run.attrs ?? [];
  if (attrs.includes("conceal")) return;
  pen.font = `${attrs.includes("italic") ? "italic" : ""} ${attrs.includes("bold") ? "bold" : ""} ${font}`;
  pen.fillStyle = glyph.foreground;
  pen.fillText(text, x, y + h / 2, w || undefined);
  if (
    !run.underline &&
    !attrs.some(
      (a) =>
        a === "strike" || a === "overline" || a === "frame" || a === "encircle",
    )
  )
    return;
  pen.save();
  pen.strokeStyle = glyph.foreground;
  if (attrs.includes("frame")) pen.strokeRect(x + 0.5, y + 0.5, w - 1, h - 1);
  if (attrs.includes("encircle")) {
    pen.beginPath();
    pen.ellipse(
      x + w / 2,
      y + h / 2,
      Math.max(0, (w - 1) / 2),
      Math.max(0, (h - 1) / 2),
      0,
      0,
      Math.PI * 2,
    );
    pen.stroke();
  }
  if (attrs.includes("strike")) pen.fillRect(x, y + h / 2, w, 1);
  if (attrs.includes("overline")) pen.fillRect(x, y, w, 1);
  if (run.underline) {
    pen.strokeStyle = run.underlineColor ?? glyph.foreground;
    if (run.underline === "dotted") pen.setLineDash([1, 1]);
    if (run.underline === "dashed") pen.setLineDash([4, 2]);
    const base = y + h - 1.5;
    pen.beginPath();
    pen.moveTo(x, base);
    if (run.underline === "curly") {
      for (let i = 1; i <= Math.ceil(w); i++)
        pen.lineTo(x + Math.min(i, w), base + Math.sin(i * 1.5));
    } else pen.lineTo(x + w, base);
    if (run.underline === "double") {
      pen.moveTo(x, base - 2);
      pen.lineTo(x + w, base - 2);
    }
    pen.stroke();
  }
  pen.restore();
}
