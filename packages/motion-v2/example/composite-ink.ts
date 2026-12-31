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
// Half a subnormal opacity may round to zero while its light is measurable.
const faint = straightInk(linearRGB(Number.MAX_VALUE, 0, 0), Number.MIN_VALUE);
const faintRed = Number.MAX_VALUE * Number.MIN_VALUE;
const faintPrint = premultipliedInk(
  linearRGB(faintRed, 0, 0),
  Number.MIN_VALUE,
);
for (const ink of [faint, faintPrint]) {
  const sample = { ...edge, ink };
  check(
    compositeInk(black, [sample]).colour.r === faintRed / 2,
    "preserve the covered contribution",
  );
  refuses(() => compositeInk(transparent, [sample]));
}
const solidBlue = straightInk(linearRGB(0, 0, 1), 1);
for (const ink of [
  straightInk(linearRGB(2 ** 1022, 0, 0), 3 * Number.MIN_VALUE),
  premultipliedInk(linearRGB(3 * 2 ** -52, 0, 0), 3 * Number.MIN_VALUE),
]) {
  const pixel = compositeInk(solidBlue, [{ ...edge, ink }]);
  check(
    pixel.colour.r === 3 * 2 ** -53 &&
      pixel.colour.b === 1 &&
      pixel.opacity === 1,
    "coverage applies to the premultiplied channels",
  );
}
channels(compositeInk(blue, [{ ...edge, inside: false }]).colour, 0, 0, 0.5);
channels(compositeInk(black, [full(transparent)]).colour, 0, 0, 0);

// The stroke is the half-plane y <= x in logical coordinates. A backing
// pixel covers a square, so a diagonal through its centre covers half.
const scale = 1.5;
function stroke(pixelX: number, pixelY: number): InkSample {
  const x = (pixelX + 0.5) / scale;
  const y = (pixelY + 0.5) / scale;
  const diagonal = (x - y) * scale;
  const coverage =
    diagonal <= -1
      ? 0
      : diagonal >= 1
        ? 1
        : diagonal < 0
          ? (1 + diagonal) ** 2 / 2
          : 1 - (1 - diagonal) ** 2 / 2;
  const inside = x >= 2 / scale && x < 4 && y >= 0 && y < 4;
  return { ink: red, coverage, inside };
}
const origin = stroke(0, 0);
const diagonal = stroke(2, 2);
check(!origin.inside && diagonal.inside && diagonal.coverage === 0.5, "clip");
channels(compositeInk(black, [origin]).colour, 0, 0, 0);
channels(compositeInk(black, [diagonal]).colour, 0.25, 0, 0);
check(stroke(3, 2).coverage === 1 && stroke(2, 3).coverage === 0, "slope");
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
refuses(() => {
  // @ts-expect-error Encoded output is not linear paint.
  straightInk(display, 1);
});
refuses(() => straightInk(linearRGB(1, 0, 0), -1));
refuses(() => compositeInk(black, [{ ...edge, coverage: 2 }]));
refuses(() => premultipliedInk(linearRGB(1, 0, 0), 0));
refuses(() =>
  compositeInk(black, [{ ...edge, ink: { ...prepared, opacity: 0 } }]),
);
