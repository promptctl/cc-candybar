import {
  cut,
  gestures,
  mapCut,
  materialFrame,
  picture,
  pictureSurface,
  pointVelocity,
  Region,
} from "@promptctl/candymotion";
import { at, front, mark, plate, sheet } from "./plate.js";

function check(value: unknown, message: string): asserts value {
  if (!value) throw Error(message);
}
const a = Symbol("card A"),
  b = Symbol("card B");
const pointers = gestures<typeof sheet>();
const px = (value: number) => ({ unit: "px" as const, value });
function displayed(view: symbol, x: number, y: number) {
  const clip = new Region(view, [
    [
      { frame: view, x: 0, y: 0 },
      { frame: view, x: 200, y: 0 },
      { frame: view, x: 200, y: 200 },
      { frame: view, x: 0, y: 200 },
    ],
  ]);
  const surface = pictureSurface<typeof view, typeof sheet, symbol>(view);
  const image = picture(
    view,
    { x: 0, y: 0, scale: 1 },
    clip,
    {
      eye: [0, 0, 0],
      viewport: { width: px(200), height: px(200), focalLength: px(100) },
    },
    [
      {
        face: front,
        region: plate,
        plane: {
          frame: sheet,
          origin: [-x, -y, 4],
          u: [1, 0, 0],
          v: [0, 1, 0],
        },
        rule: { kind: "surface", action: undefined },
      },
    ],
  );
  check(surface.complete(surface.submit(image)), "display");
  const hit = surface.pick({ x: 100, y: 100 });
  check(hit.kind === "surface", "material hit");
  return hit.hit;
}
const first = pointers.begin(a, 7, displayed(a, 2, 0.5));
const peer = pointers.begin(b, 7, displayed(b, 0.5, 2));
check(first && peer && first !== peer, "independent pointer identities");
check(!pointers.begin(a, 7, mark(1, 0.5)), "duplicate capture");
const frame = materialFrame(at(0, 0), 1);
const turned = frame.world(pointers.anchor(first)!.local, {
  x: 4,
  y: 3,
  angle: Math.PI / 2,
});
check(
  Math.abs(turned.x - 3.5) < 1e-9 && Math.abs(turned.y - 5) < 1e-9,
  "turned anchor",
);
// Refit the other view independently. Its material anchor remains unchanged.
const refit = displayed(b, 0.5, 2);
check(
  Math.abs(pointers.anchor(peer)!.local.x - refit.local.x) < 1e-9,
  "refit anchor",
);
const mapping = mapCut(front, sheet, cut(plate, at(2, 0), at(2, 4)));
const seam = mapping.survivors(pointers.anchor(first)!);
check(seam.kind === "shared", "two seam continuations");
const side = mapping.pieces[0]!.front.id;
const rebound = pointers.rebind(first, mapping.survivors, side);
check(rebound && "face" in rebound && rebound.face.id === side, "named side");
const lost = pointers.end(first, "capture lost");
check(
  lost && !lost.click && !pointers.anchor(first) && pointers.anchor(peer),
  "capture loss",
);
const velocity = pointVelocity(
  { x: 0, y: 0, angle: 0, vx: 3, vy: 0, spin: 2 },
  { frame: "world", x: 0, y: 0.5 },
);
check(
  velocity.xPerSecond === 2 && velocity.yPerSecond === 0,
  "point release velocity",
);
check(pointers.end(peer, "up")?.click, "peer click");
const cancelled = pointers.begin(a, 8, mark(2, 0.5));
check(cancelled, "seam capture");
const noSide = pointers.rebind(cancelled, mapping.survivors);
check(
  noSide && "reason" in noSide && noSide.reason === "unmapped" && !noSide.click,
  "ambiguous seam cancels",
);
// An annotation has no physical grip.
const annotations = gestures<typeof sheet>();
const one = annotations.begin(a, 1, mark(0.5, 2));
const two = annotations.begin(b, 1, mark(3.5, 2));
check(
  one && two && annotations.moved(one) && annotations.moved(two),
  "annotation drags",
);
const removed = annotations.removeView(a);
check(
  removed.length === 1 &&
    !removed[0]!.click &&
    removed[0]!.grip === undefined &&
    annotations.anchor(two) &&
    !annotations.anchor(one),
  "independent annotation cancellation",
);
check(annotations.end(two, "up")?.click === false, "drag is not a click");

// A provider can end capture during correspondence lookup. It cannot revive it.
const interrupted = pointers.begin(a, 9, mark(0.5, 2));
check(interrupted, "interrupted capture");
const attempt = pointers.rebind(interrupted, (anchor) => {
  pointers.end(interrupted, "capture lost");
  return { kind: "unique", value: anchor };
});
check(!attempt && !pointers.anchor(interrupted), "no resurrected gesture");
const captured = pointers.begin(a, 10, mark(0.5, 2));
check(
  captured &&
    Object.isFrozen(pointers.anchor(captured)!.local) &&
    Object.isFrozen(pointers.anchor(captured)!.face),
  "stable captured anchor",
);

// A borrowed point may end capture while its coordinates are being read.
const duringRead = pointers.begin(a, 11, mark(0.5, 2));
check(duringRead, "capture before borrowed correspondence");
const borrowed: ReturnType<typeof mark> = {
  face: front,
  local: {
    frame: sheet,
    get x() {
      pointers.end(duringRead, "capture lost");
      return 0.5;
    },
    y: 2,
  },
};
check(
  !pointers.rebind(duringRead, () => ({ kind: "unique", value: borrowed })) &&
    !pointers.anchor(duringRead) &&
    !pointers.end(duringRead, "up"),
  "borrow cannot revive capture",
);
let nested: symbol | undefined;
const competing: ReturnType<typeof mark> = {
  face: front,
  local: {
    frame: sheet,
    get x() {
      nested = pointers.begin(a, 12, mark(0.5, 2));
      return 0.5;
    },
    y: 2,
  },
};
check(
  !pointers.begin(a, 12, competing) &&
    nested &&
    pointers.end(nested, "up")?.click,
  "one capture per view and pointer even during borrowed reads",
);
