import {
  actionHost,
  createWorld,
  displayCommand,
  gestures,
  installAction,
  picture,
  pictureSurface,
  Region,
  linearRGB,
  straightInk,
  type LinearRGB,
  type StraightInk,
  type ActionRef,
  type LiveAction,
  type Face,
} from "@promptctl/candymotion";
import { result } from "./result.js";

function check(value: unknown, message: string): asserts value {
  if (!value) throw Error(message);
}
const scope = Symbol("dispatch"),
  material = Symbol("row ink");
const world = createWorld(scope);
const counts = new Map<number, number>();
const live = new Set<ActionRef<typeof scope>>();
const last = result(
  world.install({ id: Symbol("last dispatch"), initial: -1 }),
);
let failing: number | undefined;
const effect = (name: string) => {
  const number = Number(name);
  counts.set(number, (counts.get(number) ?? 0) + 1);
  if (number === failing) throw Error("delivery unavailable");
  return undefined;
};
const host = actionHost(world, effect);
function command(key: string, number: number): LiveAction<typeof scope> {
  return {
    key,
    name: "Dispatch",
    available: true,
    effect: String(number),
    edit(draft) {
      draft.set(last, number);
    },
  };
}
function install(key: string, number: number) {
  const [ref] = result(
    world.edit((d) => [installAction(d, command(key, number))]),
  );
  check(ref, "installed action");
  live.add(ref);
  return ref;
}
function retire(ref: ActionRef<typeof scope>) {
  result(world.withdraw(ref));
  live.delete(ref);
}
const px = (value: number) => ({ unit: "px" as const, value });
const region = new Region(material, [
  [
    { frame: material, x: -1, y: -1 },
    { frame: material, x: 1, y: -1 },
    { frame: material, x: 1, y: 1 },
    { frame: material, x: -1, y: 1 },
  ],
]);
function slot(text = true) {
  const view = Symbol("paint slot");
  const face: Face<typeof material> = {
    representation: material,
    domain: "face" as const,
    id: Symbol("slot face"),
  };
  const clip = new Region(view, [
    [
      { frame: view, x: 0, y: 0 },
      { frame: view, x: 200, y: 0 },
      { frame: view, x: 200, y: 200 },
      { frame: view, x: 0, y: 200 },
    ],
  ]);
  const surface = pictureSurface<typeof view, typeof material, typeof scope>(
    view,
  );
  let ink:
    | Readonly<{
        key: string;
        name: string | undefined;
        paint: StraightInk;
        picture: ReturnType<typeof surface.read>;
      }>
    | undefined;
  function paint(
    target: ActionRef<typeof scope>,
    colour: LinearRGB = linearRGB(0, 0, 0),
  ) {
    const presentation = host.presentation(target);
    check(presentation, "live presentation");
    const action = displayCommand(world, target);
    check(action, "live displayed command");
    const image = picture<typeof view, typeof material, typeof scope>(
      view,
      { x: 0, y: 0, scale: 1 },
      clip,
      {
        eye: [0, 0, 0],
        viewport: { width: px(200), height: px(200), focalLength: px(100) },
      },
      [
        {
          face,
          region,
          plane: {
            frame: material,
            origin: [0, 0, 4],
            u: [1, 0, 0],
            v: [0, 1, 0],
          },
          rule: { kind: "surface", action },
        },
      ],
    );
    check(surface.complete(surface.submit(image)), "paint completed");
    ink = Object.freeze({
      key: presentation.key,
      name: text ? presentation.name : undefined,
      paint: straightInk(colour, 1),
      picture: surface.read(),
    });
  }
  function pick() {
    const hit = surface.pick({ x: 100, y: 100 });
    check(hit.kind === "surface" && hit.action, "displayed action");
    return { point: hit.hit, action: hit.action };
  }
  return {
    view,
    surface,
    paint,
    pick,
    ink: () => ink,
    dispose() {
      pointers.removeView(view);
      surface.dispose();
      ink = undefined;
    },
  };
}
const pointers = gestures<typeof material>();
function press(s: ReturnType<typeof slot>) {
  const hit = s.pick();
  const id = pointers.begin(s.view, 1, hit.point);
  check(id, "press captured");
  return {
    loseCapture: () => pointers.end(id, "capture lost"),
    up() {
      const end = pointers.end(id, "up");
      return end?.click ? host.pointer(hit.action) : undefined;
    },
  };
}

const queue = Array.from({ length: 200 }, (_, n) => install(String(n), n));
const slots = Array.from({ length: 5 }, () => slot());
function scroll(start: number) {
  slots.forEach((s, i) => s.paint(queue[start + i]!));
}
scroll(0);
const originalPrint = slots[1]!.surface.read()!;
const originalInk = slots[1]!.ink()!;
const held = press(slots[1]!);
check(live.size === 200 && slots.length === 5, "initial registrations");
scroll(100);
retire(queue[1]!);
queue[1] = install("1", 201);
scroll(0);
check(
  slots[1]!.ink()?.key === originalInk.key &&
    slots[1]!.ink()?.name === originalInk.name,
  "same key and wording at the same bounds",
);
check(
  held.up()?.kind === "refused" &&
    !counts.has(1) &&
    !counts.has(201) &&
    !counts.has(101),
  "old press cannot reach either command or the recycled slot",
);
check(
  press(slots[1]!).up()?.kind === "completed" && counts.get(201) === 1,
  "fresh press",
);
check(host.focus(queue[3]!), "surviving focus");
scroll(100);
scroll(0);
check(
  host.presentation(queue[3]!)?.focused &&
    host.key("Enter", queue)?.kind === "completed" &&
    counts.get(3) === 1,
  "surviving keyboard identity",
);
check(
  originalPrint.layers.length === 1 && live.size === 200,
  "retained print and registrations",
);
const accessible = queue[4]!;
const focused = queue[3]!;
const priorStatus = host.presentation(focused)?.status;
const viaAccessibility = host.accessibility(accessible);
check(
  viaAccessibility.kind === "completed" &&
    host.presentation(accessible)?.status === viaAccessibility,
  "accessible command status",
);
const pendingPress = press(slots[4]!);
scroll(100);
failing = 4;
const revision = world.revision;
const viaPointer = pendingPress.up();
check(
  viaPointer?.kind === "effect failed" &&
    viaPointer.input === "pointer" &&
    viaPointer.revision === revision + 1 &&
    world.revision === revision + 1 &&
    result(world.read(last)) === 4 &&
    counts.get(4) === 2 &&
    !counts.has(104) &&
    host.presentation(accessible)?.status === viaPointer,
  "pointer failure updates the same command after its slot is recycled",
);
scroll(0);
check(
  host.presentation(focused)?.focused &&
    host.presentation(focused)?.status === priorStatus &&
    host.presentation(accessible)?.status === viaPointer &&
    Number(counts.get(4)) === 2,
  "repainting does not repeat an effect or change the other command",
);
failing = undefined;

const interrupted = press(slots[4]!);
const beforeLoss = world.revision;
for (const missing of [null, undefined, { ...slots[4]!.pick().action }]) {
  // @ts-expect-error Neither a missing press nor its copied callback is a pick.
  check(host.pointer(missing).kind === "invalidated", "missing picked action");
}
check(
  interrupted.loseCapture()?.click === false &&
    interrupted.up() === undefined &&
    world.revision === beforeLoss &&
    counts.get(4) === 2 &&
    host.presentation(accessible)?.status === viaPointer,
  "capture loss followed by up leaves the live command and its status alone",
);

// Swatches have no text or scroll. A press follows the live swatch across reordering.
const red = install("red", 300),
  blue = install("blue", 301);
const redColour = linearRGB(1, 0, 0),
  blueColour = linearRGB(0, 0, 1);
const swatches = [slot(false), slot(false)];
swatches[0]!.paint(red, redColour);
swatches[1]!.paint(blue, blueColour);
check(swatches[0]!.ink()?.name === undefined, "unlabelled swatches");
const redPrint = swatches[0]!.ink()!,
  bluePrint = swatches[1]!.ink()!;
check(
  redPrint.paint.colour.r === 1 &&
    bluePrint.paint.colour.b === 1 &&
    redPrint.picture,
  "distinct swatch ink",
);
const redPress = press(swatches[0]!);
swatches[0]!.paint(blue, blueColour);
swatches[1]!.paint(red, redColour);
check(
  swatches[0]!.ink()?.paint.colour.b === 1 &&
    swatches[1]!.ink()?.paint.colour.r === 1 &&
    swatches[0]!.ink()?.name === undefined &&
    swatches[1]!.ink()?.name === undefined,
  "swatch colors reordered",
);
check(
  redPress.up()?.kind === "completed" &&
    counts.get(300) === 1 &&
    !counts.has(301),
  "surviving swatch follows its admission",
);
const replacedPress = press(swatches[1]!);
retire(red);
const replacement = install("red", 302);
swatches[1]!.paint(replacement, redColour);
check(
  swatches[1]!.ink()?.key === redPrint.key &&
    swatches[1]!.ink()?.paint.colour.r === 1 &&
    redPrint.paint.colour.r === 1,
  "same red ink on a new admission",
);
check(
  replacedPress.up()?.kind === "refused" &&
    !counts.has(302) &&
    counts.get(300) === 1,
  "replaced swatch cancels",
);
check(
  press(swatches[1]!).up()?.kind === "completed" && counts.get(302) === 1,
  "new swatch",
);
const selectedSwatch = swatches[1]!.pick().action;
const swatchStatus = host.presentation(replacement)?.status;
swatches[1]!.surface.invalidate();
check(
  host.pointer(selectedSwatch).kind === "invalidated" &&
    host.presentation(replacement)?.status === swatchStatus &&
    Number(counts.get(302)) === 1,
  "a lost output cannot dispatch or change live command status",
);
const pending = press(slots[0]!);
for (const s of [...slots, ...swatches]) s.dispose();
check(pending.up() === undefined, "disposed view ends its held press");
for (const ref of [...live]) retire(ref);
check(
  Number(live.size) === 0 &&
    slots.every((s) => !s.surface.read() && !s.ink()) &&
    originalPrint.layers.length === 1,
  "retained ink survives disposal without live registrations",
);
check(host.command(queue[3]!).kind === "refused", "disposed command");
