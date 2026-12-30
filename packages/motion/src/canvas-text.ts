// [LAW:locality-or-seam] WebKit's cached Canvas text display lists retain
// duplicate custom fonts (https://bugs.webkit.org/show_bug.cgi?id=324693).
// A shadow outside the fitted raster makes WebKit draw the glyphs directly.
export function fillRasterText(
  ctx: CanvasRenderingContext2D,
  text: string,
  x: number,
  y: number,
  maxWidth?: number,
) {
  const ink = ctx.measureText(text);
  const { b, d, f } = ctx.getTransform();
  // maxWidth can pull ink toward x. Include that anchor in the horizontal
  // extent so the shadow also clears clipped text under a transformed fit.
  const left = x - Math.max(0, ink.actualBoundingBoxLeft);
  const right = x + Math.max(0, ink.actualBoundingBoxRight);
  const top = y - ink.actualBoundingBoxAscent;
  const bottom = y + ink.actualBoundingBoxDescent;
  const firstRow =
    f + Math.min(b * left, b * right) + Math.min(d * top, d * bottom);
  ctx.save();
  try {
    ctx.shadowBlur = 0;
    ctx.shadowOffsetY = Math.max(1, ctx.canvas.height - firstRow + 1);
    ctx.shadowColor = "#000";
    if (maxWidth === undefined) ctx.fillText(text, x, y);
    else ctx.fillText(text, x, y, maxWidth);
  } finally {
    ctx.restore();
  }
}
