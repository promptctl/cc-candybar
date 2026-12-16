import { Oklch } from "@promptctl/rich-js";

// [LAW:effects-at-boundaries] Keep the authored chroma until the browser
// maps it to the display. A terminal's truecolor hex would clip it to sRGB.
export function motionContext(canvas: HTMLCanvasElement) {
  return (
    canvas.getContext("2d", { colorSpace: "display-p3" }) ??
    canvas.getContext("2d")
  );
}

export function ink({ l, c, h, alpha }: Oklch): string {
  return `oklch(${l} ${c} ${h} / ${alpha})`;
}

type Stop = readonly [at: number, color: Oklch];

// Canvas gradients don't expose a choice of interpolation space. Sample the
// rich-js curve once, then reuse its stops at any position, size or scale.
export function ramp(first: Stop, ...rest: Stop[]) {
  const colors: [number, string][] = [[first[0], ink(first[1])]];
  let [start, from] = first;
  for (const [end, to] of rest) {
    const steps = Math.max(1, Math.ceil(from.deltaE(to) * 32));
    for (let i = 1; i < steps; i++) {
      const t = i / steps;
      colors.push([start + (end - start) * t, ink(from.mix(to, t))]);
    }
    colors.push([end, ink(to)]);
    start = end;
    from = to;
  }
  return (gradient: CanvasGradient) => {
    for (const [at, color] of colors) gradient.addColorStop(at, color);
    return gradient;
  };
}
