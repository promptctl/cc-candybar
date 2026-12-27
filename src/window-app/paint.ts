import { colorStops } from "./motion-ink.js";

// [LAW:effects-at-boundaries] Keep the authored chroma until the browser
// maps it to the display. A terminal's truecolor hex would clip it to sRGB.
export function motionContext(canvas: HTMLCanvasElement) {
  return (
    canvas.getContext("2d", { colorSpace: "display-p3" }) ??
    canvas.getContext("2d")
  );
}

export function ramp(...stops: Parameters<typeof colorStops>) {
  const colors = colorStops(...stops);
  return (gradient: CanvasGradient) => {
    for (const [at, color] of colors) gradient.addColorStop(at, color);
    return gradient;
  };
}
