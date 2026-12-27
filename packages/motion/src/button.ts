import { cellLen, graphemes } from "@promptctl/rich-js";
import {
  copyCanvas,
  lettering,
  type Ink,
  type GlyphSlot,
  type Lettering,
} from "./ink.js";
import { MotionError, type Vec } from "./contract.js";
import type { box } from "./measure.js";

type Host = NonNullable<ReturnType<typeof box>>;

// [LAW:parse-dont-validate] Describe just the text the canvas can reproduce.
// Anything else stays under the host's native renderer.
function text(node: HTMLButtonElement, style: CSSStyleDeclaration) {
  const content = node.firstChild;
  const ring =
    style.outlineStyle === "solid" &&
    style.outlineWidth === "1px" &&
    style.outlineOffset === "-1px";
  if (
    node.childNodes.length !== 1 ||
    !content ||
    content.nodeType !== 3 ||
    style.backgroundImage !== "none" ||
    style.transform !== "none" ||
    style.scale !== "none" ||
    style.translate !== "none" ||
    style.rotate !== "none" ||
    style.clipPath !== "none" ||
    style.maskImage !== "none" ||
    style.mixBlendMode !== "normal" ||
    style.textOverflow !== "clip" ||
    (!ring && !["none", "auto"].includes(style.outlineStyle)) ||
    (style.borderRadius !== "0px" && !(ring && style.borderRadius === "50%")) ||
    [
      style.borderTopWidth,
      style.borderBottomWidth,
      style.borderLeftWidth,
      style.borderRightWidth,
    ].some((v) => parseFloat(v) > 0) ||
    style.textTransform !== "none" ||
    style.whiteSpace !== "pre" ||
    style.direction !== "ltr" ||
    style.writingMode !== "horizontal-tb" ||
    style.letterSpacing !== "normal" ||
    !["normal", "0px"].includes(style.wordSpacing) ||
    style.fontVariant !== "normal" ||
    !["normal", "100%"].includes(style.fontStretch) ||
    style.fontFeatureSettings !== "normal" ||
    style.fontVariationSettings !== "normal" ||
    style.opacity !== "1" ||
    style.filter !== "none" ||
    style.boxShadow !== "none" ||
    style.textShadow !== "none"
  )
    throw new MotionError(
      "Expected an opaque rectangular text button with white-space: pre and no border, shadow or transform",
    );

  return {
    content,
    label: content.textContent!,
    font: [
      style.fontStyle,
      style.fontWeight,
      style.fontSize,
      style.fontFamily,
    ].join(" "),
    foreground: style.color,
    outline: ring ? style.outlineColor : undefined,
    ellipse: style.borderRadius === "50%",
    lines: style.textDecorationLine.split(" "),
    lineStyle: style.textDecorationStyle,
    lineColor: style.textDecorationColor,
    background: style.backgroundColor,
    focus: node.ownerDocument.activeElement === node,
    alignment: [
      style.textAlign,
      style.textIndent,
      style.lineHeight,
      style.paddingTop,
      style.paddingLeft,
      style.paddingBottom,
      style.paddingRight,
    ],
  };
}

/** A single-line label's consecutive colors, ending at UTF-16 offsets. */
export interface ColorRange {
  readonly end: number;
  readonly foreground: string;
  readonly background: string;
  readonly decoration?: string;
}

// [LAW:types-are-the-program] A repaint can change every color without
// replacing the finite lettering occurrence or the measured text node.
export type ButtonPaint =
  | Ink
  | { readonly ranges: readonly ColorRange[]; readonly lettering?: Ink };

export interface ButtonInk {
  readonly signature: string;
  readonly lettering?: Lettering;
  readonly ink: HTMLCanvasElement;
}

// [LAW:locality-or-seam] Layout can move the same button repeatedly.
// Only the attributes affecting its local ink require another rasterization.
export function inscribeButton(
  node: HTMLButtonElement,
  style: CSSStyleDeclaration,
  host: Host,
  originPx: Vec,
  sizePx: Vec,
  previous: ButtonInk | undefined,
  paint?: ButtonPaint,
): ButtonInk {
  const { content, ...description } = text(node, style);
  const ranges = paint && "ranges" in paint ? paint.ranges : undefined;
  const run = paint && "ranges" in paint ? paint.lettering : paint;
  const signature = JSON.stringify([sizePx, description, ranges]);
  if (previous?.signature === signature && previous.lettering?.run === run)
    return previous;
  const { label, font, background, foreground, focus } = description;
  const doc = node.ownerDocument;
  const [w, h] = sizePx;
  const ink = doc.createElement("canvas");
  ink.width = Math.ceil(w * 2);
  ink.height = Math.ceil(h * 2);
  const ctx = ink.getContext("2d");
  if (!ctx) throw new MotionError("Cannot draw button text");
  ctx.scale(ink.width / w, ink.height / h);
  ctx.fillStyle = background;
  ctx.fillRect(0, 0, w, h);
  // Canvas serializes opaque sRGB as hex. Check the pixel only for other spaces.
  if (
    !ctx.fillStyle.startsWith("#") &&
    ctx.getImageData(0, 0, 1, 1).data[3] !== 255
  )
    throw new MotionError("The button requires an opaque background");
  const range = doc.createRange();
  function measure(start: number, end: number) {
    range.setStart(content, start);
    range.setEnd(content, end);
    const {
      originPx: [x, y],
      sizePx: [width, height],
    } = host.measure(range.getBoundingClientRect());
    return { left: x - originPx[0], top: y - originPx[1], width, height };
  }
  ctx.font = font;
  // [LAW:one-source-of-truth] Check shaping across the whole line. A
  // change of color never asks the browser to lay out a shorter label.
  function lineBox(line: string, start: number) {
    const box = measure(start, start + line.length);
    if (Math.abs(ctx!.measureText(line).width - box.width) > 0.75)
      throw new MotionError(
        "Canvas and the button disagree about the line width",
      );
    return box;
  }
  const lines = [];
  if (ranges) {
    if (label.includes("\n") || ranges.at(-1)?.end !== label.length)
      throw new MotionError("Color ranges must cover one button line");
    lineBox(label, 0);
    let start = 0;
    let edge = 0;
    for (const color of ranges) {
      const { end } = color;
      if (!Number.isInteger(end) || end <= start || end > label.length)
        throw new MotionError("Expected consecutive button color ranges");
      const box = measure(start, end);
      // Snap adjacent backgrounds to one raster edge, including padding.
      const right =
        end === label.length
          ? w
          : (Math.round(((box.left + box.width) * ink.width) / w) * w) /
            ink.width;
      ctx.fillStyle = color.background;
      ctx.fillRect(edge, 0, right - edge, h);
      lines.push({
        ...box,
        start,
        line: label.slice(start, end),
        foreground: color.foreground,
        lineColor: color.decoration ?? color.foreground,
        row: 0,
      });
      start = end;
      edge = right;
    }
  } else {
    let start = 0;
    for (const [row, line] of label.split("\n").entries()) {
      if (line)
        lines.push({
          ...lineBox(line, start),
          start,
          line,
          foreground,
          lineColor: description.lineColor,
          row,
        });
      start += line.length + 1;
    }
  }
  if (focus) {
    ctx.strokeStyle = foreground;
    ctx.lineWidth = 2;
    ctx.strokeRect(1, 1, w - 2, h - 2);
  }
  if (description.outline) {
    ctx.strokeStyle = description.outline;
    ctx.lineWidth = 1;
    if (description.ellipse) {
      ctx.beginPath();
      ctx.ellipse(
        w / 2,
        h / 2,
        Math.max(0, (w - 1) / 2),
        Math.max(0, (h - 1) / 2),
        0,
        0,
        2 * Math.PI,
      );
      ctx.stroke();
    } else ctx.strokeRect(0.5, 0.5, w - 1, h - 1);
  }
  const paper = run && copyCanvas(ink).canvas;
  ctx.textBaseline = "middle";
  const slots: GlyphSlot[] = [];
  let col = 0;
  for (const {
    row,
    line,
    start,
    left,
    top,
    width,
    height,
    foreground,
    lineColor,
  } of lines) {
    if (!ranges) col = 0;
    ctx.fillStyle = foreground;
    ctx.fillText(line, left, top + height / 2);
    for (const mark of description.lines) {
      if (mark === "none") continue;
      const baseline =
        top +
        (mark === "underline"
          ? height * 0.85
          : mark === "overline"
            ? 1
            : height / 2);
      ctx.save();
      ctx.strokeStyle = lineColor;
      if (description.lineStyle === "dotted") ctx.setLineDash([1, 1]);
      if (description.lineStyle === "dashed") ctx.setLineDash([3, 2]);
      ctx.beginPath();
      ctx.moveTo(left, baseline);
      if (description.lineStyle === "wavy") {
        for (let i = 1; i <= width; i++)
          ctx.lineTo(left + i, baseline + Math.sin((i * Math.PI) / 3));
      } else ctx.lineTo(left + width, baseline);
      if (description.lineStyle === "double") {
        ctx.moveTo(left, baseline + 2);
        ctx.lineTo(left + width, baseline + 2);
      }
      ctx.stroke();
      ctx.restore();
    }
    if (run) {
      // A terminal advance describes the replacement string. The browser
      // alone knows the pixel advance in this particular button font.
      let offset = start;
      for (const glyph of graphemes(line)) {
        const box = measure(offset, offset + glyph.length);
        offset += glyph.length;
        slots.push({
          glyph,
          row,
          col,
          x: box.left,
          y: top,
          width: box.width,
          height,
          font,
          foreground,
        });
        col += cellLen(glyph);
      }
    }
  }

  return {
    signature,
    ink,
    lettering: run && paper && lettering(run, slots, paper),
  };
}
