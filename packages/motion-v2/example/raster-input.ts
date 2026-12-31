import {
  argumentContract,
  createWorld,
  displayAction,
  installArgumentAction,
  RasterUpload,
  rasterPicture,
  rasterSurface,
  Region,
  type RasterLayer,
} from "@promptctl/candymotion";
import { result } from "./result.js";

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

// Tight glyph ink and zero-ink layers cannot shrink or drop their hit targets.
function box(left: number, top: number, right: number, bottom: number) {
  return new Region(frame, [
    [
      { frame, x: left, y: top },
      { frame, x: right, y: top },
      { frame, x: right, y: bottom },
      { frame, x: left, y: bottom },
    ],
  ]);
}
{
  const unit = { x: 0, y: 0, scale: 1 };
  const panelSize = { width: 20, height: 8 };
  const cellId = Symbol("cell");
  const blockerId = Symbol("zero-ink blocker");
  const bgId = Symbol("background");
  const tightInk = new RasterUpload({
    x: 2,
    y: 2,
    width: 4,
    height: 4,
    pixels: new Uint8Array(16).fill(200),
  });
  const tintedTightInk = new RasterUpload({
    x: 2,
    y: 2,
    width: 4,
    height: 4,
    pixels: new Uint8Array(16).fill(120),
  });
  const bgInk = new RasterUpload({
    x: 0,
    y: 0,
    width: 20,
    height: 8,
    pixels: new Uint8Array(160).fill(50),
  });
  const emptyInk = new RasterUpload({
    x: 0,
    y: 0,
    width: 0,
    height: 0,
    pixels: new Uint8Array(0),
  });
  const bgLayer: RasterLayer<symbol> = {
    ink: bgInk,
    destination: { x: 0, y: 0 },
    blend: "replace nonzero",
    targets: [
      {
        id: bgId,
        region: box(0, 0, 20, 8),
        rule: { kind: "surface", action: undefined },
      },
    ],
  };
  const cellLayer: RasterLayer<symbol> = {
    ink: tightInk,
    destination: { x: 0, y: 0 },
    clip: { x: 0, y: 0, width: 8, height: 8 },
    blend: "replace nonzero",
    targets: [
      {
        id: cellId,
        region: box(0, 0, 8, 8),
        rule: { kind: "surface", action: undefined },
      },
    ],
  };
  const blockerLayer: RasterLayer<symbol> = {
    ink: emptyInk,
    destination: { x: 10, y: 0 },
    clip: { x: 10, y: 0, width: 8, height: 8 },
    blend: "over",
    targets: [
      {
        id: blockerId,
        region: box(0, 0, 8, 8),
        rule: { kind: "block" },
      },
    ],
  };
  const baseFrame = rasterPicture(window, unit, panelSize, [
    bgLayer,
    cellLayer,
  ]);
  // Repainting tight ink damages only its ink bounds, not the full hit clip.
  const tintedFrame = rasterPicture(
    window,
    unit,
    panelSize,
    [bgLayer, { ...cellLayer, ink: tintedTightInk }],
    baseFrame,
  );
  check(
    tintedFrame.damage?.x === 2 &&
      tintedFrame.damage?.y === 2 &&
      tintedFrame.damage?.width === 4 &&
      tintedFrame.damage?.height === 4,
    "tight ink damage expanded beyond ink bounds",
  );
  // Adding a zero-ink blocker preserves hit order without repainting.
  const blockedFrame = rasterPicture(
    window,
    unit,
    panelSize,
    [bgLayer, cellLayer, blockerLayer],
    baseFrame,
  );
  check(
    !blockedFrame.damage && !blockedFrame.batches && !blockedFrame.copiedBytes,
    "zero-ink blocker caused repaint work",
  );
  const d = rasterSurface<typeof window, symbol>(window);
  check(d.complete(d.submit(blockedFrame)), "tight and zero-ink surface");
  const insideInk = d.pick({ x: 3, y: 3 });
  const outsideInkInsideCell = d.pick({ x: 1, y: 4 });
  const outsideCellOnBg = d.pick({ x: 8, y: 4 });
  const insideBlocker = d.pick({ x: 14, y: 4 });
  const beforeBlocker = d.pick({ x: 9.5, y: 4 });
  const afterBlocker = d.pick({ x: 18, y: 4 });
  check(
    insideInk.kind === "surface" &&
      insideInk.id === cellId &&
      outsideInkInsideCell.kind === "surface" &&
      outsideInkInsideCell.id === cellId &&
      outsideCellOnBg.kind === "surface" &&
      outsideCellOnBg.id === bgId &&
      insideBlocker.kind === "blocked" &&
      insideBlocker.id === blockerId &&
      beforeBlocker.kind === "surface" &&
      beforeBlocker.id === bgId &&
      afterBlocker.kind === "surface" &&
      afterBlocker.id === bgId,
    "tight glyph ink or zero-ink blocker clipped hit targets",
  );
  d.dispose();
  tightInk.dispose();
  tintedTightInk.dispose();
  bgInk.dispose();
  emptyInk.dispose();
}

// Mutating a caller's structural action object after picture capture cannot
// switch the completed picture's held press or subsequent picks to another command.
{
  const scope = Symbol("immutable command");
  const world = createWorld(scope);
  const committed = result(world.install({ id: Symbol(), initial: 0 }));
  const contract = argumentContract((n: number) => n);
  const [first, second] = result(
    world.edit((d) => [
      installArgumentAction(d, {
        contract,
        name: "first",
        available: true,
        effect: "first-effect",
        edit(change, value) {
          change.set(committed, value);
        },
      }),
      installArgumentAction(d, {
        contract,
        name: "second",
        available: true,
        effect: "second-effect",
        edit(change, value) {
          change.set(committed, value);
        },
      }),
    ]),
  );
  const firstAction = displayAction(world, first, 1)!;
  const secondAction = displayAction(world, second, 2)!;
  const authored = { activate: firstAction.activate };
  const dot = new RasterUpload({
    x: 0,
    y: 0,
    width: 1,
    height: 1,
    pixels: new Uint8Array([255]),
  });
  const pic = rasterPicture<typeof window, typeof scope>(
    window,
    { x: 0, y: 0, scale: 1 },
    { width: 1, height: 1 },
    [
      {
        ink: dot,
        destination: { x: 0, y: 0 },
        blend: "replace nonzero",
        targets: [
          {
            id,
            region: box(0, 0, 1, 1),
            rule: { kind: "surface", action: authored },
          },
        ],
      },
    ],
  );
  const s = rasterSurface<typeof window, typeof scope>(window);
  check(s.complete(s.submit(pic)), "immutable command picture");
  const held = s.pick({ x: 0.5, y: 0.5 });
  check(held.kind === "surface" && held.action, "held press");
  authored.activate = secondAction.activate;
  const effects: string[] = [];
  const heldOutcome = held.action.activate(world, (name) => {
    effects.push(name);
  });
  const fresh = s.pick({ x: 0.5, y: 0.5 });
  check(fresh.kind === "surface" && fresh.action, "fresh pick");
  const freshOutcome = fresh.action.activate(world, (name) => {
    effects.push(name);
  });
  check(
    heldOutcome.kind === "completed" &&
      freshOutcome.kind === "completed" &&
      result(world.read(committed)) === 1 &&
      effects.join() === "first-effect,first-effect",
    "mutated rule.action.activate switched completed picture command",
  );
  s.dispose();
  dot.dispose();
  result(world.dispose());
}
