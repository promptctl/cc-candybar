// [LAW:effects-at-boundaries] CanvasText and Canvas depend on the bar's
// color scheme. The 2D context alone assumes a light page. Ask CSS for
// both colors here, then use the same hex representation as xterm.
export function palette(bar: HTMLElement) {
  const canvas = bar.ownerDocument.createElement("canvas");
  const context = canvas.getContext("2d");
  if (!context)
    throw Error("Cannot resolve the bar colors without a 2D canvas");
  canvas.hidden = true;
  canvas.style.cssText = "color:CanvasText;background-color:Canvas";
  bar.append(canvas);
  const { color, backgroundColor } =
    bar.ownerDocument.defaultView!.getComputedStyle(canvas);
  canvas.remove();
  const hex = (css: string) => {
    context.fillStyle = css;
    return context.fillStyle;
  };
  return { foreground: hex(color), background: hex(backgroundColor) };
}
