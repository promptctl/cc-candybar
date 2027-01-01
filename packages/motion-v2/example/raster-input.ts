import {
  argumentContract,
  createWorld,
  displayAction,
  installArgumentAction,
  type ArgumentAction,
  type DisplayedAction,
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

// The admission is fixed at capture. Only the handler of that admission
// may change while a press is held.
const scope = Symbol("two printed commands");
const world = createWorld(scope);
const chosen = result(world.install({ id: Symbol(), initial: 0 }));
let duringCopy: (() => void) | undefined;
const contract = argumentContract((n: number) => {
  duringCopy?.();
  return n;
});
function handler(offset: number): ArgumentAction<typeof scope, number> {
  return {
    name: "reserve",
    available: true,
    effect: undefined,
    contract,
    edit(d, n) {
      d.set(chosen, offset + n);
    },
  };
}
const [first, second] = result(
  world.edit(
    (d) =>
      [
        installArgumentAction(d, handler(10)),
        installArgumentAction(d, handler(20)),
      ] as const,
  ),
);
const rule = {
  kind: "surface" as const,
  action: displayAction(world, first, 1)!,
};
const mark = new RasterUpload({
  x: 0,
  y: 0,
  width: 1,
  height: 1,
  pixels: Uint8Array.of(200),
});
const shape = cap(0, 1);
function command(selected: {
  kind: "surface";
  action: DisplayedAction<typeof scope>;
}) {
  return rasterPicture<typeof window, typeof scope>(
    window,
    { x: 0, y: 0, scale: 1 },
    size,
    [
      {
        ink: mark,
        destination: { x: 0, y: 0 },
        blend: "over",
        targets: [{ id, region: shape, rule: selected }],
      },
    ],
  );
}
const selected = command(rule);
const buttons = rasterSurface<typeof window, typeof scope>(window);
const press = { x: 0.5, y: 0.5 };
check(buttons.complete(buttons.submit(selected)), "initial command");
const held = buttons.pick(press);
check(held.kind === "surface" && held.action, "hold first command");
for (const candidate of [{ activate: rule.action.activate }, held.action]) {
  let refused = false;
  try {
    // @ts-expect-error Neither a copied callback nor a held press can issue a command.
    command({ kind: "surface", action: candidate });
  } catch {
    refused = true;
  }
  check(refused, "an unissued command entered a picture");
}
rule.action = displayAction(world, second, 2)!;
result(world.set(first, handler(30)));
check(
  held.action.activate(world, () => undefined).kind === "completed" &&
    result(world.read(chosen)) === 31,
  "held press retargeted",
);
result(world.set(chosen, 0));
const again = buttons.pick(press);
check(
  again.kind === "surface" &&
    again.action?.activate(world, () => undefined).kind === "completed" &&
    result(world.read(chosen)) === 31,
  "new press retargeted",
);

// Re-completing the same bitmap cannot revive an input from a lost view.
result(world.set(chosen, 0));
const revision = world.revision;
duringCopy = () => {
  buttons.invalidate();
  check(buttons.complete(buttons.submit(selected)), "restore during copy");
};
const interrupted = held.action.activate(world, () => undefined);
duringCopy = undefined;
check(
  interrupted.kind === "invalidated" &&
    world.revision === revision &&
    result(world.read(chosen)) === 0,
  "view retired during argument copy",
);
const restored = buttons.pick(press);
check(
  restored.kind === "surface" &&
    restored.action?.activate(world, () => undefined).kind === "completed" &&
    result(world.read(chosen)) === 31,
  "a fresh press in the restored view can activate",
);

for (const end of ["invalidate", "dispose"] as const) {
  const waiting = buttons.submit(selected);
  let refused = false;
  try {
    buttons.submit(
      new Proxy(selected, {
        get(target, key, receiver) {
          if (key === "view") buttons[end]();
          return Reflect.get(target, key, receiver);
        },
      }),
    );
  } catch {
    refused = true;
  }
  check(
    refused &&
      !buttons.complete(waiting) &&
      !buttons.read() &&
      buttons.pick(press).kind === "miss" &&
      held.action.activate(world, () => undefined).kind === "invalidated",
    "submission crossed a surface lifetime",
  );
  if (end === "invalidate")
    check(
      buttons.complete(buttons.submit(selected)),
      "live view could not recover",
    );
}
mark.dispose();
result(world.dispose());

// A key's rim covers the entire cell around a narrowly cropped glyph.
// Its neighbour intercepts input without contributing any paint.
const cell = new Region(frame, [
  [
    { frame, x: 0, y: 0 },
    { frame, x: 8, y: 0 },
    { frame, x: 8, y: 8 },
    { frame, x: 0, y: 8 },
  ],
]);
const glyph: RasterLayer<symbol> = {
  ink: new RasterUpload({
    x: 2,
    y: 2,
    width: 4,
    height: 4,
    pixels: new Uint8Array(16).fill(200),
  }),
  destination: { x: 0, y: 0 },
  clip: { x: 0, y: 0, width: 8, height: 8 },
  blend: "over",
  targets: [{ id, region: cell, rule: { kind: "surface", action: undefined } }],
};
const blank: RasterLayer<symbol> = {
  ink: new RasterUpload({
    x: 0,
    y: 0,
    width: 0,
    height: 0,
    pixels: new Uint8Array(0),
  }),
  destination: { x: 10, y: 0 },
  clip: { x: 10, y: 0, width: 8, height: 8 },
  blend: "over",
  targets: [{ id: guard, region: cell, rule: { kind: "block" } }],
};
const row = rasterSurface<typeof window, symbol>(window);
function submitRow(...layers: Array<RasterLayer<symbol>>) {
  const next = rasterPicture(
    window,
    { x: 0, y: 0, scale: 1 },
    { width: 20, height: 8 },
    layers,
    row.read(),
  );
  check(row.complete(row.submit(next)), "display keyboard row");
  return next;
}
const cellAt = (x: number) => row.pick({ x, y: 4 }).kind;
const oneKey = submitRow(glyph);
check(
  oneKey.batches === 1 &&
    oneKey.pixels()[81] === 0 &&
    oneKey.pixels()[83] === 200 &&
    cellAt(1) === "surface" &&
    cellAt(3) === "surface" &&
    cellAt(8) === "miss" &&
    cellAt(14) === "miss",
  "the cell includes the unpainted margin",
);
const guarded = submitRow(blank, glyph);
check(
  !guarded.damage &&
    !guarded.batches &&
    !guarded.copiedBytes &&
    cellAt(14) === "blocked" &&
    cellAt(18) === "miss",
  "a blank blocker requires no paint",
);
const inset = submitRow(
  { ...glyph, clip: { x: 2, y: 0, width: 6, height: 8 } },
  blank,
);
check(
  !inset.damage &&
    cellAt(1) === "miss" &&
    cellAt(3) === "surface" &&
    cellAt(14) === "blocked",
  "clip independently of tight glyph bounds",
);
row.dispose();
glyph.ink.dispose();
blank.ink.dispose();
