import {
  RasterUpload,
  rasterPicture,
  rasterSurface,
  Region,
  type RasterLayer,
} from "@promptctl/candymotion";

function check(ok: unknown, reason: string): asserts ok {
  if (!ok) throw Error(reason);
}

// A keyboard overlay paints above its keycap. The hatch passes through,
// while its narrow guard intercepts the press, all without a world.
const window = Symbol("operator");
const frame = Symbol("keycap");
const id = Symbol("key");
const mapping = { x: -2, y: 5, scale: 2 };
const size = { width: 4, height: 2 };
function cap(left: number, right: number) {
  return new Region(frame, [
    [
      { frame, x: left, y: 0 },
      { frame, x: right, y: 0 },
      { frame, x: right, y: 1 },
      { frame, x: left, y: 1 },
    ],
  ]);
}
const bytes = new Uint8Array([15, 35, 55]);
const ink = { x: -1, y: 0, width: 3, height: 1, pixels: bytes };
const destination = { x: 2, y: 1 };
const clip = { x: 2, y: 0, width: 2, height: 2 };
const key: RasterLayer<symbol> = {
  ink: new RasterUpload(ink),
  destination,
  clip,
  targets: [
    { id, region: cap(-1, 2), rule: { kind: "surface", action: undefined } },
  ],
  blend: "replace nonzero",
};
const guard = Symbol("guard");
const patch: RasterLayer<symbol> = {
  ...key,
  ink: new RasterUpload({ ...ink, pixels: new Uint8Array([255, 255, 255]) }),
  targets: [
    { id: guard, region: cap(0, 0.25), rule: { kind: "block" } },
    { id: Symbol(), region: cap(-1, 2), rule: { kind: "pass" } },
  ],
};
const picture = rasterPicture(window, mapping, size, [key, patch]);
const a = rasterSurface<typeof window, symbol>(window);
const b = rasterSurface<typeof window, symbol>(window);
const noGuard = rasterPicture(
  window,
  mapping,
  size,
  [key, { ...patch, targets: [] }],
  picture,
);
check(
  !noGuard.damage && !noGuard.batches && !noGuard.copiedBytes,
  "action-only edit repainted",
);
const bare = rasterPicture(window, mapping, size, [key], picture);
check(
  bare.pixels()[6] === 35 &&
    bare.batches === 1 &&
    bare.damage?.x === 2 &&
    bare.damage?.width === 2,
  "exposed keycap",
);
// Repaint below an unchanged, translucent foreground. A replay of just
// the edited layer would hide the foreground, and failing to clear first
// would count the old opacity twice.
const glass = {
  ...patch,
  blend: "over" as const,
  ink: new RasterUpload({ ...ink, pixels: new Uint8Array([0, 127, 127]) }),
};
const lit = rasterPicture(window, mapping, size, [key, glass]);
const shade = {
  ...key,
  ink: new RasterUpload({ ...ink, pixels: new Uint8Array([0, 60, 0]) }),
};
const dim = rasterPicture(window, mapping, size, [shade, glass], lit);
check(
  dim.batches === 2 &&
    dim.pixels().join() === "0,0,0,0,0,0,157,127" &&
    lit.pixels()[7] === 155,
  "changed ground through translucent ink",
);
glass.ink.dispose();
shade.ink.dispose();
key.ink.dispose();
patch.ink.dispose();
const initial = a.submit(picture);
const delayed = b.submit(picture);
const retired = a.submit(picture);
check(
  a.discard(retired) && !a.complete(retired) && !a.discard(delayed),
  "submission isolation",
);
check(a.complete(initial) && !b.read(), "independent completions");
bytes.fill(0);
destination.x = 0;
clip.x = 0;
mapping.scale = 1;
picture.pixels().fill(0);
const pixels = a.read()!.pixels();
check(pixels.join() === "0,0,0,0,0,0,255,255", "the captured image");
const blocked = a.pick({ x: -0.95, y: 5.7 });
const hit = a.pick({ x: -0.75, y: 5.7 });
check(
  blocked.kind === "blocked" &&
    blocked.id === guard &&
    hit.kind === "surface" &&
    hit.id === id &&
    hit.local.x === 0.5,
  "subpixel guard",
);
check(
  a.pick({ x: -1.25, y: 5.7 }).kind === "miss" &&
    a.pick({ x: 0, y: 5.7 }).kind === "miss",
  "half-open clip",
);
let coerced = false;
check(
  a.pick({
    // @ts-expect-error A raw host reading must already be numeric.
    x: {
      valueOf() {
        coerced = true;
        return -0.75;
      },
    },
    y: 5.7,
  }).kind === "miss" && !coerced,
  "coerced pointer",
);
const next = a.submit(noGuard);
check(
  a.pick({ x: -0.95, y: 5.7 }).kind === "blocked" &&
    a.complete(next) &&
    a.pick({ x: -0.95, y: 5.7 }).kind === "surface",
  "action change without paint",
);
const expired = a.pick({
  get x() {
    a.invalidate();
    return -0.75;
  },
  y: 5.7,
});
check(
  expired.kind === "miss" && a.read() === undefined && b.complete(delayed),
  "invalidation during sampling",
);
check(b.pick({ x: -0.75, y: 5.7 }).kind === "surface", "retained peer picture");
a.dispose();
b.dispose();

// The artwork uses a large integer origin. Rounding a local coordinate to
// binary64 before the inclusion test would move a press onto its right edge.
const offset = 2 ** 53 - 2;
const texture = new RasterUpload({
  x: -offset,
  y: 0,
  width: 2,
  height: 1,
  pixels: new Uint8Array([255, 255]),
});
const translated = rasterPicture(window, { x: 0, y: 0, scale: 1 }, size, [
  {
    ink: texture,
    destination: { x: offset, y: 0 },
    blend: "over",
    targets: [
      { region: cap(-offset, 1 - offset), rule: { kind: "block" }, id },
    ],
  },
]);
const c = rasterSurface<typeof window, symbol>(window);
check(
  c.complete(c.submit(translated)) &&
    c.pick({ x: 0.75, y: 0.5 }).kind === "blocked" &&
    c.pick({ x: 1.25, y: 0.5 }).kind === "miss",
  "local coordinate lost before inclusion",
);
c.dispose();
texture.dispose();
