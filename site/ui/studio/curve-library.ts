import type { Cubic, Curve, Spring } from "./easing";

const cubic = (x1: number, y1: number, x2: number, y2: number): Cubic => ({ kind: "cubic", x1, y1, x2, y2 });
const spring = (mass: number, stiffness: number, damping: number): Spring => ({ kind: "spring", mass, stiffness, damping });

// Preset coordinates from the easing.dev library. Keep full precision when
// changing a different handle, including the third decimal in Out Cubic.
export const families = {
  Out: {
    Out: cubic(0, 0, .58, 1),
    "Out Quad": cubic(.25, .46, .45, .94), "Out Cubic": cubic(.215, .61, .355, 1),
    "Out Quart": cubic(.165, .84, .44, 1), "Out Quint": cubic(.23, 1, .32, 1),
    "Out Expo": cubic(.19, 1, .22, 1), "Out Circ": cubic(.075, .82, .165, 1),
    "Quick Out": cubic(0, 0, .2, 1), "Swift Out": cubic(.175, .885, .32, 1.1),
    "Overshoot Out": cubic(.175, .885, .32, 1.275),
  },
  In: {
    In: cubic(.42, 0, 1, 1),
    "In Quad": cubic(.55, .085, .68, .53), "In Cubic": cubic(.55, .055, .675, .19),
    "In Quart": cubic(.895, .03, .685, .22), "In Quint": cubic(.755, .05, .855, .06),
    "In Expo": cubic(.95, .05, .795, .035), "In Circ": cubic(.6, .04, .98, .335),
    Anticipate: cubic(1, -.4, .35, .95),
  },
  "In Out": {
    Ease: cubic(.25, .1, .25, 1), "In Out": cubic(.42, 0, .58, 1),
    "In Out Quad": cubic(.455, .03, .515, .955), "In Out Cubic": cubic(.645, .045, .355, 1),
    "In Out Quart": cubic(.77, 0, .175, 1), "In Out Quint": cubic(.86, 0, .07, 1),
    "In Out Expo": cubic(1, 0, 0, 1), "In Out Circ": cubic(.785, .135, .15, .86),
  },
  Springs: {
    Spring: spring(1, 100, 10), Buoyant: spring(10, 900, 80), Elegant: spring(1.2, 150, 19),
    Bob: spring(.1, 131.1, 2.3), Fling: spring(4, 800, 80), Swift: spring(.3, 280, 18),
    Float: spring(2, 290, 15), Slow: spring(.2, 26.7, 4.1), Snap: spring(.4, 320, 20),
    Stern: spring(1.2, 550, 30), Boingoingoing: spring(.1, 1000, 1.5),
  },
};
export const library = {
  Linear: cubic(0, 0, 1, 1), ...families.Out, ...families.In, ...families["In Out"], ...families.Springs,
};
export const favorites = [
  "Out Cubic", "Out Expo", "Overshoot Out",
  "Linear", "In Cubic", "In Out Cubic",
  "Anticipate", "Spring", "Float",
] satisfies (keyof typeof library)[];
export const defaultCurve = library["Out Cubic"];
const names = new Map(Object.entries(library).map(([name, curve]) => [JSON.stringify(curve), name]));
export const curveName = (curve: Curve) => names.get(JSON.stringify(curve)) ?? "Custom";
