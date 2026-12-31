import {
  colourTransform,
  compositeInk,
  linearRGB,
  premultipliedInk,
  straightInk,
  type InkSample,
  type LinearRGB,
} from "@promptctl/candymotion";

function check(ok: unknown, message: string): asserts ok {
  if (!ok) throw Error(message);
}

function channels(actual: LinearRGB, r: number, g: number, b: number) {
  check(
    Math.abs(actual.r - r) < 1e-12 &&
      Math.abs(actual.g - g) < 1e-12 &&
      Math.abs(actual.b - b) < 1e-12,
    `unexpected colour ${JSON.stringify(actual)}`,
  );
}

function refuses(action: () => unknown) {
  try {
    action();
  } catch {
    return;
  }
  throw Error("expected invalid ink to be refused");
}

const black = straightInk(linearRGB(0, 0, 0), 1);
const white = straightInk(linearRGB(1, 1, 1), 1);
const red = straightInk(linearRGB(1, 0, 0), 0.5);
const blue = straightInk(linearRGB(0, 0, 1), 0.5);
const full = (ink: typeof red | typeof blue): InkSample => ({
  ink,
  coverage: 1,
  inside: true,
});

channels(compositeInk(black, [full(blue), full(red)]).colour, 0.5, 0, 0.25);
channels(compositeInk(white, [full(blue), full(red)]).colour, 0.75, 0.25, 0.5);
channels(compositeInk(black, [full(red), full(blue)]).colour, 0.25, 0, 0.5);
const transparent = straightInk(linearRGB(0, 0, 0), 0);
const translucent = compositeInk(transparent, [full(blue), full(red)]);
check(translucent.opacity === 0.75, "transparent ground");
channels(translucent.colour, 0.5, 0, 0.25);

const edge = { ink: red, coverage: 0.5, inside: true };
channels(compositeInk(black, [edge]).colour, 0.25, 0, 0);
const prepared = premultipliedInk(linearRGB(0.5, 0, 0), 0.5);
channels(compositeInk(black, [{ ...edge, ink: prepared }]).colour, 0.25, 0, 0);
channels(compositeInk(blue, [{ ...edge, inside: false }]).colour, 0, 0, 0.5);
channels(compositeInk(black, [full(transparent)]).colour, 0, 0, 0);

// A fractional backing scale changes the sampled edge coverage.
const coverageAt = (x: number) => Math.max(0, Math.min(1, x - 0.5));
const stroke = (x: number, inside: boolean) => ({
  ink: red,
  coverage: coverageAt(x),
  inside,
});
channels(compositeInk(black, [stroke(0, false)]).colour, 0, 0, 0);
channels(compositeInk(black, [stroke(1, true)]).colour, 0.25, 0, 0);
const display = colourTransform("srgb").convert(
  compositeInk(black, [edge]).colour,
);
check(Math.abs(display.r - 0.5370987304831942) < 1e-12, "encode after mixing");

function meter(value: number) {
  return compositeInk(straightInk(linearRGB(value, value, value), 1), [edge]);
}
channels(meter(0).colour, 0.25, 0, 0);
channels(meter(1).colour, 1, 0.75, 0.75);

function* borrowed(): Iterable<InkSample> {
  const cursor = {
    ink: blue,
    coverage: 1,
    inside: true,
    get command(): never {
      throw Error("paint read a command");
    },
  };
  yield cursor;
  cursor.ink = red;
  yield cursor;
}
channels(compositeInk(black, borrowed()).colour, 0.5, 0, 0.25);
refuses(() => straightInk(display as unknown as LinearRGB, 0.5));
refuses(() => straightInk(linearRGB(1, 0, 0), -1));
refuses(() => compositeInk(black, [{ ...edge, coverage: 2 }]));
refuses(() => premultipliedInk(linearRGB(1, 0, 0), 0));
if (false) {
  // @ts-expect-error Encoded output is not linear paint.
  straightInk(display, 1);
}
