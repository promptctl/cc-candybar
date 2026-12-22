import { MotionError, type Vec } from "./contract.js";

// [LAW:one-source-of-truth] The canvas fills the padding box. A DOMRect
// includes borders and transforms. clientWidth rounds fractional CSS pixels.
export function box(root: HTMLElement) {
  const view = root.ownerDocument.defaultView;
  if (!view) throw new MotionError("The motion root lost its window");
  const style = view.getComputedStyle(root);
  const left = parseFloat(style.borderLeftWidth),
    top = parseFloat(style.borderTopWidth);
  const right = parseFloat(style.borderRightWidth),
    bottom = parseFloat(style.borderBottomWidth);
  const borderBox = style.boxSizing === "border-box";
  const width =
    parseFloat(style.width) +
    (borderBox
      ? -left - right
      : parseFloat(style.paddingLeft) + parseFloat(style.paddingRight));
  const height =
    parseFloat(style.height) +
    (borderBox
      ? -top - bottom
      : parseFloat(style.paddingTop) + parseFloat(style.paddingBottom));
  const bounds = root.getBoundingClientRect();
  const sx = bounds.width / (width + left + right),
    sy = bounds.height / (height + top + bottom);
  if (![width, height, sx, sy].every((n) => Number.isFinite(n) && n > 0))
    throw new MotionError("The presentation surface has no area");
  return {
    width,
    height,
    scale: view.devicePixelRatio,
    measure(rect: DOMRect) {
      const originPx: Vec = [
        (rect.left - bounds.left) / sx - left,
        (rect.top - bounds.top) / sy - top,
      ];
      const sizePx: Vec = [rect.width / sx, rect.height / sy];
      return { originPx, sizePx };
    },
  };
}
