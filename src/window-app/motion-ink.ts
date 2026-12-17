import { Oklch, parseHexColor } from "@promptctl/rich-js";

export function ink({ l, c, h, alpha }: Oklch): string {
  return `oklch(${l} ${c} ${h} / ${alpha})`;
}

type Stop = readonly [at: number, color: Oklch];

// Canvas gradients don't expose a choice of interpolation space. Sample the
// rich-js curve once, then reuse its stops at any position, size or scale.
export function colorStops(first: Stop, ...rest: Stop[]) {
  const colors: Array<[number, string]> = [[first[0], ink(first[1])]];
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
  return colors;
}

// [LAW:effects-at-boundaries] The painter maps physical heat onto the
// display spectrum. The solver never sees colors or the display gamut.
const metal = [
  new Oklch(0.24, 0.08, 26),
  new Oklch(0.54, 0.2, 35),
  new Oklch(0.8, 0.19, 57),
  new Oklch(0.959, 0.128, 96),
  new Oklch(1, 0, 103),
];

export function incandescence(heat: number) {
  const level = heat * (metal.length - 1);
  const i = Math.min(metal.length - 2, Math.floor(level));
  return metal[i]!.mix(metal[i + 1]!, level - i);
}

// [LAW:single-enforcer] Only resolved hex colors go through rich-js.
// Leave a system color for the browser if the theme supplies no paper.
export function reflection(foreground: string, paper?: string) {
  if (!paper?.startsWith("#")) return foreground;
  if (!foreground.startsWith("#")) return paper;
  return ink(
    Oklch.fromRgba(parseHexColor(paper)).mix(
      Oklch.fromRgba(parseHexColor(foreground)),
      1 / 3,
    ),
  );
}
