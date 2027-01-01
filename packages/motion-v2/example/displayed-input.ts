import {
  argumentContract,
  createWorld,
  displayAction,
  installArgumentAction,
  picture,
  pictureSurface,
  Region,
  type ArgumentAction,
  type ArgumentActionRef,
  type PictureLayer,
  type Quantity,
  type SpatialPlane,
} from "@promptctl/candymotion";
import { result } from "./result.js";

function check(value: unknown, message: string): asserts value {
  if (!value) throw Error(message);
}
const scope = Symbol("input"),
  view = Symbol("view"),
  frame = Symbol("card");
const world = createWorld(scope);
const value = result(world.install({ id: Symbol(), initial: 0 }));
const contract = argumentContract((a: { readonly n: number }) =>
  Object.freeze({ n: a.n }),
);
function handler(
  offset: number,
): ArgumentAction<typeof scope, { readonly n: number }> {
  return {
    contract,
    name: "send",
    available: true,
    effect: "sent",
    edit(draft, arg) {
      draft.set(value, arg.n + offset);
    },
  };
}
const [a, b] = result(
  world.edit((d) => [
    installArgumentAction(d, handler(0)),
    installArgumentAction(d, handler(100)),
  ]),
);
check(a && b, "installed actions");
function shown(
  target: ArgumentActionRef<typeof scope, { readonly n: number }>,
  n: number,
) {
  const action = displayAction(world, target, { n });
  check(action, "display action");
  return action;
}
let effects = 0;
const effect = () => {
  effects++;
  return undefined;
};
const px = (value: number): Quantity<"px"> => ({ unit: "px", value });
const camera = {
  eye: [0, 0, 0] as const,
  viewport: { width: px(200), height: px(120), focalLength: px(100) },
};
const corners = <R extends symbol>(
  f: R,
  x: number,
  y: number,
  w: number,
  h: number,
) => [
  { frame: f, x, y },
  { frame: f, x: x + w, y },
  { frame: f, x: x + w, y: y + h },
  { frame: f, x, y: y + h },
];
const clip = new Region(view, [corners(view, 0, 0, 200, 120)]);
const card = new Region(frame, [corners(frame, -1, -1, 2, 2)]);
const flat: SpatialPlane<typeof frame> = {
  frame,
  origin: [0, 0, 4],
  u: [1, 0, 0],
  v: [0, 1, 0],
};
const tilt = (s: number): SpatialPlane<typeof frame> => ({
  ...flat,
  u: [Math.SQRT1_2, 0, s * Math.SQRT1_2],
});
const faceA = {
  id: Symbol("A"),
  representation: frame,
  domain: "face",
} as const;
const faceB = {
  id: Symbol("B"),
  representation: frame,
  domain: "face",
} as const;
type Layer = PictureLayer<typeof frame, typeof scope>;
const layer = (
  face: typeof faceA,
  plane: SpatialPlane<typeof frame>,
  target: typeof a,
  n: number,
): Layer => ({
  face,
  plane,
  region: card,
  rule: { kind: "surface", action: shown(target, n) },
});
const make = (layers: readonly Layer[], x = 0, y = 0, scale = 1) =>
  picture(view, { x, y, scale }, clip, camera, layers);
const surface = pictureSurface<typeof view, typeof frame, typeof scope>(view);
const first = make([layer(faceA, tilt(-1), a, 17), layer(faceB, flat, b, 42)]);
const second = make([layer(faceA, tilt(1), a, 17), layer(faceB, flat, b, 42)]);
check(surface.complete(surface.submit(first)), "first displayed");
check(surface.read()?.layers.length === 2, "drawable completed picture");
const delayed = surface.submit(second);
const pick = (x: number, y = 60) => surface.pick({ x, y });
function faceAt(x: number, expected: symbol | undefined) {
  const hit = pick(x);
  check(
    expected === undefined
      ? hit.kind === "miss"
      : hit.kind === "surface" && hit.hit.face.id === expected,
    "displayed face",
  );
}
// A submitted picture owns the pose and mapping used to draw it.
const mutableOrigin: [number, number, number] = [0, 0, 4];
const mutableMapping = { x: 0, y: 0, scale: 1 };
const mutableEye: [number, number, number] = [0, 0, 0];
const mutableCamera = { eye: mutableEye, viewport: { ...camera.viewport } };
const captured = picture(view, mutableMapping, clip, mutableCamera, [
  { ...layer(faceA, flat, a, 17), plane: { ...flat, origin: mutableOrigin } },
]);
let uncapturedRefused = false;
try {
  const { view: v, mapping, clip: c, projection: p, layers } = captured;
  // @ts-expect-error A picture must capture its drawing inputs first.
  surface.submit({ view: v, mapping, clip: c, projection: p, layers });
} catch {
  uncapturedRefused = true;
}
check(uncapturedRefused, "uncaptured pictures cannot be submitted");
let spreadRefused = false;
try {
  const copied = { ...captured, mapping: mutableMapping };
  // @ts-expect-error A spread does not carry the private capture authority.
  surface.submit(copied);
} catch {
  spreadRefused = true;
}
check(spreadRefused, "spread cannot issue a captured picture");
mutableOrigin[0] = 100;
mutableMapping.x = 100;
mutableEye[0] = 100;
mutableCamera.viewport.focalLength = px(1);
surface.complete(surface.submit(captured));
faceAt(100, faceA.id);
surface.complete(surface.submit(first));
faceAt(110, faceA.id);
faceAt(123, faceB.id);
faceAt(126, undefined);
function fire(x: number, expected: number) {
  const hit = pick(x);
  check(hit.kind === "surface" && hit.action, "action at displayed point");
  check(
    hit.action.activate(world, effect).kind === "completed" &&
      result(world.read(value)) === expected,
    "displayed command",
  );
}
fire(110, 17);
fire(123, 142);
check(surface.complete(delayed), "second displayed");
faceAt(110, faceB.id);
fire(110, 142);
check(Number(effects) === 3, "one effect per displayed command");
effects = 0;

// Input is mapped and captured before a new window position or scale arrives.
const small = new Region(frame, [corners(frame, -0.2, -0.2, 0.4, 0.4)]);
const deskPlane = { ...flat, origin: [-2.4, 0, 4] as const };
const desktop = make(
  [
    {
      face: faceA,
      plane: deskPlane,
      region: small,
      rule: { kind: "surface", action: shown(a, 17) },
    },
  ],
  100,
  0,
  2,
);
surface.complete(surface.submit(desktop));
const held = surface.pick({ x: 120, y: 30 });
check(held.kind === "surface" && held.action, "desktop hit at backing x40");
const mutable = { n: 42 };
const later = displayAction(world, a, mutable)!;
mutable.n = 999;
result(world.set(a, handler(1)));
surface.complete(
  surface.submit(
    make(
      [
        {
          face: faceA,
          plane: flat,
          region: card,
          rule: { kind: "surface", action: later },
        },
      ],
      140,
      15,
      1,
    ),
  ),
);
check(
  held.action.activate(world, effect).kind === "completed" &&
    result(world.read(value)) === 18 &&
    Number(effects) === 1,
  "held argument and current handler",
);
check(
  later.activate(world, effect).kind === "completed" &&
    result(world.read(value)) === 43 &&
    Number(effects) === 2,
  "new argument captured",
);
result(world.set(a, { ...handler(2), available: false }));
check(
  held.action.activate(world, effect).kind === "unavailable" &&
    Number(effects) === 2,
  "disabled",
);
result(world.set(a, handler(3)));
const incompatible = argumentContract((a: { readonly n: number }) =>
  Object.freeze({ n: a.n }),
);
check(
  !world.set(a, { ...handler(4), contract: incompatible }).accepted,
  "a live admission cannot change its argument contract",
);

// A different contract needs a new admission. Returning to the first contract
// cannot revive either old picture.
const other = argumentContract((s: string) => s);
const [replacement] = result(
  world.edit((d) => {
    d.withdraw(a);
    return [
      installArgumentAction(d, {
        contract: other,
        name: "send",
        available: true,
        effect: "sent",
        edit(draft, _s) {
          draft.set(value, 500);
        },
      }),
    ];
  }),
);
check(replacement, "replacement");
const [restored] = result(
  world.edit((d) => {
    d.withdraw(replacement);
    return [installArgumentAction(d, handler(4))];
  }),
);
check(
  restored &&
    held.action.activate(world, effect).kind === "refused" &&
    later.activate(world, effect).kind === "refused" &&
    Number(effects) === 2,
  "old admission cannot revive",
);
check(
  shown(restored, 10).activate(world, effect).kind === "completed" &&
    result(world.read(value)) === 14 &&
    Number(effects) === 3,
  "new admission",
);

const perforated = new Region(frame, [
  corners(frame, -1, -1, 2, 2),
  corners(frame, -0.25, -0.25, 0.5, 0.5),
]);
const mask = {
  id: Symbol("mask"),
  representation: frame,
  domain: "face",
} as const;
const near = { ...flat, origin: [0, 0, 2] as const };
const back: Layer = layer(faceB, flat, b, 42);
const masked = (kind: "pass" | "block") =>
  make([back, { face: mask, plane: near, region: perforated, rule: { kind } }]);
surface.complete(surface.submit(masked("pass")));
faceAt(100, faceB.id);
faceAt(120, faceB.id);
surface.complete(surface.submit(masked("block")));
faceAt(100, faceB.id);
check(pick(120).kind === "blocked", "explicit blocker");
class Highlight {
  get kind() {
    return "pass" as const;
  }
}
surface.complete(
  surface.submit(
    make([
      back,
      { face: mask, plane: near, region: card, rule: new Highlight() },
    ]),
  ),
);
faceAt(100, faceB.id);
surface.complete(
  surface.submit(
    make([
      back,
      { face: mask, plane: flat, region: card, rule: { kind: "block" } },
    ]),
  ),
);
check(pick(100).kind === "tie", "equal depth has explicit tie");
const renewed = make([layer(faceA, flat, restored, 11)]);
surface.complete(surface.submit(renewed));
const beforeLoss = pick(100);
check(beforeLoss.kind === "surface" && beforeLoss.action, "hit before loss");
const pending = surface.submit(renewed);
surface.invalidate();
check(
  !surface.complete(pending) &&
    pick(100).kind === "miss" &&
    beforeLoss.action.activate(world, effect).kind === "invalidated",
  "loss invalidates old hits and submissions",
);
surface.complete(surface.submit(renewed));
const afterRestore = pick(100);
check(
  afterRestore.kind === "surface" &&
    afterRestore.action &&
    afterRestore.action.activate(world, effect).kind === "completed",
  "restored surface accepts new hits",
);
const changedView = make([layer(faceB, flat, b, 19)]);
const interrupted = surface.pick({
  get x() {
    surface.invalidate();
    surface.complete(surface.submit(changedView));
    return 100;
  },
  y: 60,
});
check(interrupted.kind === "miss", "mapping invalidated during input");
faceAt(100, faceB.id);
const interruptedWithSamePicture = surface.pick(
  new Proxy(
    { x: 100, y: 60 },
    {
      has(_desktop, property) {
        if (property === "frame") {
          surface.invalidate();
          surface.complete(surface.submit(changedView));
        }
        return false;
      },
    },
  ),
);
check(
  interruptedWithSamePicture.kind === "miss",
  "a new surface generation can display the same picture",
);
faceAt(100, faceB.id);
check(
  // @ts-expect-error A backing or material point is not a desktop press.
  surface.pick({ frame, x: 100, y: 60 }).kind === "miss",
  "a point from another frame cannot select displayed ink",
);

const issued = shown(restored, 11);
const retargeted = { kind: "surface" as const, action: issued };
surface.complete(surface.submit(make([{ ...back, rule: retargeted }])));
retargeted.action = shown(b, 42);
result(world.withdraw(restored));
const retired = pick(100);
const priorEffects = effects;
check(
  retired.kind === "surface" &&
    retired.action?.activate(world, effect).kind === "refused" &&
    effects === priorEffects,
  "changing the source rule cannot redirect a held command",
);
let delegated = false;
try {
  const action = { ...issued };
  // @ts-expect-error A copied callback cannot issue a displayed admission.
  make([{ ...back, rule: { kind: "surface", action } }]);
} catch {
  delegated = true;
}
check(delegated, "reject delegated callbacks at picture capture");

const copying = argumentContract((a: { n: number }) => ({ n: a.n }));
const baseCommand: ArgumentAction<typeof scope, { n: number }> = {
  ...handler(0),
  contract: copying,
  edit(draft, arg) {
    draft.set(value, arg.n);
    arg.n++;
  },
};
const alternate = result(
  world.install({ id: Symbol(), initial: baseCommand }, (action) => action),
);
const mutableArgument = { n: 7 };
const repeated = displayAction(world, alternate, mutableArgument)!;
mutableArgument.n = 99;
for (const expected of [7, 7]) {
  check(
    repeated.activate(world, effect).kind === "completed" &&
      result(world.read(value)) === expected,
    "each handler receives an independent copy of the stored argument",
  );
}
const alternateContract = argumentContract((a: { n: number }) => ({ n: a.n }));
result(world.set(alternate, { ...baseCommand, contract: alternateContract }));
const beforeIncompatible = world.revision;
check(
  repeated.activate(world, effect).kind === "refused" &&
    world.revision === beforeIncompatible,
  "alternate storage cannot authorize a different argument contract",
);
check(
  displayAction(world, alternate, { n: 42 })?.activate(world, effect).kind ===
    "completed" && result(world.read(value)) === 42,
  "a fresh picture can select the new handler and its contract",
);

// These callbacks run at different points in a real proposal. The action
// must keep the same accepted input through the last preparation.
for (const interruption of [
  "available",
  "effect",
  "capture",
  "prepare",
  "view",
  "peer",
] as const) {
  let interrupt: (() => void) | undefined;
  function at(stage: "available" | "effect" | "capture" | "prepare") {
    if (
      stage === interruption ||
      (stage === "capture" &&
        (interruption === "view" || interruption === "peer"))
    ) {
      const before = interrupt;
      interrupt = undefined;
      before?.();
    }
  }
  const destination = result(
    world.install({ id: Symbol(), initial: { n: 0 } }, (sample) => {
      at("prepare");
      return { n: sample.n };
    }),
  );
  const sibling = result(world.install({ id: Symbol(), initial: 0 }));
  const command: ArgumentAction<typeof scope, number> = {
    name: "Show",
    contract: argumentContract((n) => {
      at("capture");
      return n;
    }),
    get available() {
      at("available");
      return true;
    },
    get effect() {
      at("effect");
      return "sent";
    },
    edit(draft, n) {
      draft.set(value, n);
      draft.set(destination, { n });
    },
  };
  const target =
    interruption === "available" || interruption === "effect"
      ? result(world.install({ id: Symbol(), initial: command }, (v) => v))
      : result(
          world.edit(
            (draft) => [installArgumentAction(draft, command)] as const,
          ),
        )[0];
  const ink = make([
    {
      ...back,
      rule: { kind: "surface", action: displayAction(world, target, 73) },
    },
  ]);
  surface.complete(surface.submit(ink));
  const press = pick(100);
  check(
    press.kind === "surface" && press.action,
    "picked interruption control",
  );
  const oldValue = result(world.read(value));
  const oldEffects = effects;
  const revision = world.revision;
  interrupt = () => {
    if (interruption === "view") {
      surface.invalidate();
      check(
        surface.complete(surface.submit(ink)),
        "same picture in the next view generation",
      );
    } else if (interruption === "peer") result(world.set(sibling, 1));
    else result(world.withdraw(target));
  };
  const outcome = press.action.activate(world, effect);
  if (interruption === "peer") {
    check(
      outcome.kind === "completed" &&
        world.revision === revision + 2 &&
        effects === oldEffects + 1 &&
        result(world.read(value)) === 73,
      "an unrelated accepted edit does not interrupt the selected command",
    );
  } else {
    check(
      outcome.kind === (interruption === "view" ? "invalidated" : "refused") &&
        world.revision === revision + (interruption === "view" ? 0 : 1) &&
        effects === oldEffects &&
        result(world.read(value)) === oldValue &&
        result(world.read(destination)).n === 0,
      "a retired command or view cannot publish its captured action",
    );
    if (interruption === "view") fire(100, 73);
  }
}
surface.dispose();
check(
  afterRestore.action.activate(world, effect).kind === "invalidated",
  "disposed surface invalidates held hits",
);
check(pick(100).kind === "miss" && !surface.complete(delayed), "disposed view");
result(world.dispose());
