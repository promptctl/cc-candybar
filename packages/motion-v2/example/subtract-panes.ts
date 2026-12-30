import {
  accepted,
  area,
  capturePoint,
  createTimedWorld,
  intersectRegions,
  locate,
  sameRegion,
  subtractRegions,
  type Point,
} from "@promptctl/candymotion";
import { panePair } from "./glasswing-combine.js";
import { installLayout, type LayoutRequest } from "./glasswing-layout.js";
import { packedRegion } from "./glasswing-pane.js";
import { result } from "./result.js";

const frame = Symbol("print after cutting");

function same(actual: unknown, expected: unknown) {
  if (JSON.stringify(actual) !== JSON.stringify(expected))
    throw Error(
      `expected ${JSON.stringify(expected)}, got ${JSON.stringify(actual)}`,
    );
}

for (const offset of [0, 2 ** 56])
  for (const turn of [false, true])
    for (const reverse of [false, true]) {
      const layout = { offset, turn, reverse };
      const stripe = panePair(frame, "stripe", layout);
      const cut = subtractRegions(stripe.left, stripe.right)!;
      same(area(cut.region), 11);
      same(
        cut.originsAt(stripe.at(3, 1.25)).map((source) => source.operand),
        ["left"],
      );
      const where = stripe.at(3.5, 1.5);
      const [origin] = cut.originsAt(where);
      if (!origin || origin.region !== stripe.right)
        throw Error("new wall did not come from the cutter");
      const [wall] = cut.survivors("right", stripe.right, origin.at);
      if (!wall || !(stripe.local(wall.start).x > stripe.local(wall.end).x))
        throw Error("new wall did not reverse orientation");
      if (
        !(stripe.local(origin.edge.start).x < stripe.local(origin.edge.end).x)
      )
        throw Error("the cutter's own direction changed");
      same(
        [
          cut.originsAt(stripe.mark).length,
          cut.survivors("left", stripe.left, stripe.mark).length,
        ],
        [0, 0],
      );

      const slope = panePair(frame, "slant", layout);
      const slanted = subtractRegions(slope.left, slope.right)!;
      const corner = capturePoint(frame, slope.mark);
      same(area(slanted.region), 10.25);
      const found = slanted.originsAt(corner);
      same(found.map(({ operand }) => operand).sort(), ["left", "right"]);
      for (const source of found)
        same(
          slanted.survivors(source.operand, source.region, source.at).length,
          1,
        );
      const rounded: Point<typeof frame> = { frame, x: corner.x, y: corner.y };
      if (
        slanted
          .originsAt(rounded)
          .some((source) => source.region === slope.right)
      )
        throw Error("rounded mark followed the exact cutter");
      same(subtractRegions(slope.left, slope.left), undefined);

      const holes = panePair(frame, "holes", layout);
      const common = intersectRegions(holes.left, holes.right);
      if (common.kind !== "overlap") throw Error("missing shared glass");
      same(
        [
          area(common.material.region),
          area(subtractRegions(holes.left, holes.right)!.region),
        ],
        [11, 1],
      );

      // A cutter meeting the outside of a wall has not exposed that wall.
      const square = panePair(frame, "adjacent", layout);
      const strip = (x: number) =>
        packedRegion(
          frame,
          square.at,
          [[x, 0.5, 4, 0.5, 4, 1.5, x, 1.5]],
          reverse,
        );
      const touched = subtractRegions(square.left, strip(2))!;
      same(area(touched.region), 4);
      if (!sameRegion(touched.region, square.left))
        throw Error("unexposed junctions split the old rim");
      same(
        touched.originsAt(square.mark).map(({ operand }) => operand),
        ["left"],
      );
      const moved = strip(1.75);
      const trimmed = subtractRegions(square.left, moved)!;
      same(area(trimmed.region), 3.75);
      same(trimmed.originsAt(square.mark).length, 0);
      const newPoint = square.at(1.75, 1);
      same(
        trimmed.originsAt(newPoint).map(({ operand }) => operand),
        ["right"],
      );
      const [wallAfter] = trimmed.survivors("right", moved, newPoint);
      if (
        !wallAfter ||
        !(square.local(wallAfter.start).y < square.local(wallAfter.end).y)
      )
        throw Error("the new vertical wall has the wrong material side");
    }

for (const unrelated of [0, 32, 64]) {
  const w = createTimedWorld(Symbol("installed pane editor"), {
    unit: "simulation ms",
    value: 10,
  });
  const stripe = panePair(frame, "stripe");
  const request = (
    pair: ReturnType<typeof panePair<typeof frame>>,
  ): LayoutRequest<typeof frame> => ({
    left: pair.left,
    right: pair.right,
    operation: "difference",
  });
  const selected = {
    ...request(stripe),
    get mark(): never {
      throw Error("the material owner asked for the view's mark");
    },
  };
  const [ref] = result(
    w.edit((draft) => [installLayout(draft, selected)] as const),
  );
  const peer = result(w.install({ id: Symbol(), initial: 0 }));
  for (let i = 0; i < unrelated; i++)
    result(w.install({ id: Symbol(), initial: i }));
  const revisions: number[] = [];
  const subscription = result(
    w.watch(
      [accepted(ref, (reading) => reading, Object.is)],
      (reading) => reading,
      (sample) => revisions.push(sample.revision),
    ),
  );
  const old = result(w.read(ref));
  if (old.kind !== "material") throw Error("expected old glass");
  const retained = old.material.originsAt(stripe.at(3, 1.25));
  const printer = old.material.originsAt(stripe.at(3.5, 1.5));
  same(
    printer.map(({ operand }) => operand),
    ["right"],
  );
  if (result(w.read(ref)) !== old)
    throw Error("inspecting the rim changed the material");
  same([old.area, retained.map(({ operand }) => operand)], [11, ["left"]]);
  const revision = w.revision;
  const tick = w.time.tick.value;
  const invalid = w.set(ref, {
    ...request(stripe),
    // @ts-expect-error JavaScript callers can supply an unrecognized choice.
    operation: "unknown",
  });
  if (
    invalid.accepted ||
    invalid.cause !== "provider refused" ||
    !(invalid.error instanceof RangeError) ||
    result(w.read(ref)) !== old ||
    w.revision !== revision
  )
    throw Error("an unrecognized operation changed the accepted glass");
  same(revisions, [revision]);

  const pinch = panePair(frame, "pinch");
  const refused = w.edit((draft) => {
    draft.set(peer, 1);
    draft.set(ref, request(pinch));
  });
  if (
    refused.accepted ||
    refused.cause !== "provider refused" ||
    !(refused.error instanceof RangeError) ||
    w.revision !== revision ||
    result(w.read(ref)) !== old ||
    result(w.read(peer)) !== 0 ||
    w.time.tick.value !== tick ||
    w.time.wake !== undefined
  )
    throw Error("pinched outline escaped its proposed edit");
  same(revisions, [revision]);

  const inward = panePair(frame, "inward");
  result(
    w.edit((draft) => {
      draft.set(peer, 1);
      draft.set(ref, request(inward));
    }),
  );
  const next = result(w.read(ref));
  if (next.kind !== "material") throw Error("expected repaired glass");
  same(
    [next.area, next.material.region.contours.length, result(w.read(peer))],
    [14, 2, 1],
  );
  same(locate(next.material.region, inward.at(2, 1.25)), "void");
  same(
    next.material.originsAt(inward.mark).map(({ operand }) => operand),
    ["right", "right"],
  );
  same(revisions, [revision, revision + 1]);
  result(w.time.advance(360_000));
  same(revisions, [revision, revision + 1]);
  subscription.unsubscribe();
  result(w.dispose());
  same(
    old.material.originsAt(retained[0]!.at).map(({ operand }) => operand),
    ["left"],
  );
}
