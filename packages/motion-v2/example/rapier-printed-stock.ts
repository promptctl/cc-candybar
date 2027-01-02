import {
  accepted,
  ballistic,
  claim,
  emitter,
  flight,
  inheritSurface,
  locate,
  mapCut,
  partitionAtSites,
  plateFrame,
  Region,
  worldPoint,
  type Point,
} from "@promptctl/candymotion";
import {
  breakOnImpact,
  plateStock,
  separating,
  onCarrier,
  sprayOnBreak,
  type AssemblyFrame,
  type PartitionedPlate,
  type BodyId,
  type Separation,
} from "@promptctl/candymotion/rapier";
import { R, copy, setup, expect, impulse } from "./rapier-load.js";
import { counted, nativeCost } from "./rapier-counters.js";
import { result } from "./result.js";
import { ms } from "./drive.js";
import { pictures } from "./pictures.js";
import { centre } from "./rapier-star.js";

const paper = Symbol("printed strip");
const at = (x: number, y = 0.5): Point<typeof paper> => ({
  frame: paper,
  x,
  y,
});
const face = { id: Symbol(), domain: "face", representation: paper } as const;
function check(ok: unknown, reason: string): asserts ok {
  if (!ok) throw Error(reason);
}
function refuses(operation: () => unknown) {
  try {
    operation();
  } catch (error) {
    if (error instanceof RangeError) return;
    throw error;
  }
  throw Error("invalid member selection");
}
function print(count: number, reverse = false) {
  const region = new Region(paper, [
    [at(0, 0), at(count, 0), at(count, 1), at(0, 1)],
  ]);
  const sites = Array.from({ length: count }, (_, i) => ({
    id: Symbol(),
    at: at(i + 0.5),
  }));
  const { division } = partitionAtSites(
    region,
    reverse ? sites.reverse() : sites,
  );
  check(division, "missing strip");
  return division;
}
type Pattern = ReturnType<typeof print>;
function plate(division: Pattern, x: number): PartitionedPlate {
  return {
    id: Symbol(),
    x,
    y: 0,
    shape: { kind: "partition", division, metresPerUnit: 0.5 },
    motion: { kind: "dynamic", density: 4 },
  };
}

// Two rolls reuse a pattern. One end of A remains riveted at a shared
// material mark. B receives an independently computed pair of releases.
function tear(retry: boolean) {
  const pattern = print(5, retry);
  const a = plate(pattern, -5),
    b = plate(pattern, 5);
  const mark = at(1);
  const mount = {
    id: Symbol(),
    x: -5.75,
    y: 0,
    shape: { kind: "box", halfWidth: 0.1, halfHeight: 0.1 },
    motion: { kind: "fixed" },
    sensor: true,
  } as const;
  const { w, state, port, read } = setup(retry ? [b, a, mount] : [a, b, mount]);
  const initial = read();
  const id = initial.member(a.id)!;
  const first = plateStock(initial, id, pattern);
  const other = plateStock(initial, initial.member(b.id)!, pattern);
  const [left, middle] = pattern.parts;
  const tail = pattern.parts.at(-1)!;
  const end = first.member(left.id),
    next = first.member(middle.id),
    waiting = first.member(tail.id);
  const selected = first.release(initial, [end]);
  const pair = [other.member(left.id), other.member(middle.id)];
  const peer = other.release(initial, retry ? pair.reverse() : pair);
  check(peer.split.division.seams.length === 2, "lost adjacent departing seam");
  refuses(() => other.release(initial, [end]));
  refuses(() => first.release(initial, [end, end]));
  refuses(() => first.release(initial, []));
  refuses(() => {
    // @ts-expect-error a pattern region conveys no live stock authority
    first.release(initial, [left.id]);
  });
  const rev = w.revision;
  const submit = (split: Separation) =>
    w.edit((d) => d.submit(port, "release", separating(split), copy));
  check(
    !submit(onCarrier(id, pattern)).accepted && w.revision === rev,
    "bypassed live binding",
  );
  const key = Symbol("rivet");
  result(
    w.set(state, {
      kind: "pin",
      key,
      a: plateFrame(pattern.source, 0.5).on(id, mark),
      b: centre(initial.member(mount.id)!),
      contacts: false,
    }),
  );
  const pin = read().connection(key)!;
  // A fresh cut and the admitted stock occupy the very same outline.
  // An unusable cut must not acquire a pin or wait for a future impact.
  const unbound = onCarrier(id, pattern);
  const prior = w.revision;
  check(
    read().canSeparate(selected.split) &&
      !read().canSeparate(unbound) &&
      !w.set(state, {
        kind: "follow",
        id: pin.id,
        split: unbound,
        part: middle.id,
        at: mark,
      }).accepted &&
      !breakOnImpact(w, state, port, id, pattern.source, {
        unit: "N s",
        value: 1,
      }).accepted &&
      prior === w.revision,
    "admitted an unusable cut",
  );
  result(
    w.set(state, {
      kind: "follow",
      id: pin.id,
      split: selected.split,
      part: selected.destination(next),
      at: mark,
    }),
  );
  const slot = result(w.slot({ id: Symbol(), initial: "seat" }));
  const reservation = result(
    w.connect(
      [
        claim("seat"),
        {
          role: "stock",
          accepts: (f: AssemblyFrame) => !!first.resolve(f, waiting),
        },
      ],
      { seat: slot, stock: state },
    ),
  );
  function ink(reverse: boolean) {
    const drawing = mapCut(
      face,
      paper,
      reverse ? pattern.parts.slice().reverse() : pattern.parts,
    );
    const sample = inheritSurface(drawing, (p) => p.local.x, -1);
    const front = drawing.pieces.find((p) => p.region === tail.region)!.front;
    return (frame: AssemblyFrame) => {
      const placed = first.resolve(frame, waiting)!;
      const local = at(4.5);
      const world = worldPoint(
        frame.get(placed.body)!,
        plateFrame(placed.region, 0.5).on(placed.body, local),
      );
      return { tone: sample({ face: front, local }), x: world.x };
    };
  }
  const view = pictures(w, state, ink(false));
  const frames: number[] = [];
  const listener = retry
    ? view.observe((frame) => frames.push(frame.x))
    : undefined;
  result(submit(selected.split));
  check(
    !submit(first.release(read(), [next]).split).accepted,
    "conflicting direct separation",
  );
  const [sender] = result(
    w.edit((d) => {
      const ready = d.install({ id: Symbol(), initial: true });
      return [
        d.contribute(
          port,
          { source: "peer", decide: () => "once" },
          (_ready: boolean) => separating(peer.split),
          [0],
          [accepted(ready)],
          (value) => value,
          copy,
        ),
      ] as const;
    }),
  );
  const before = read();
  let provisional: BodyId | undefined, stale: Separation | undefined;
  if (retry) {
    const veto = result(
      w.connect(
        [
          {
            role: "check",
            accepts: (f: AssemblyFrame) => {
              if (f.get(id)) return true;
              provisional = first.resolve(f, waiting)?.body;
              stale = first.release(f, [next]).split;
              return false;
            },
          },
        ],
        { check: state },
      ),
    );
    const refused = w.time.elapse(ms(15));
    check(
      !refused.accepted &&
        !refused.transfers.length &&
        read() === before &&
        provisional &&
        frames.length === 1 &&
        w.time.backlog === 1 &&
        w.time.remainder.decimal === "5" &&
        result(w.claimAt(slot))?.owner === reservation,
      "leaked proposed membership",
    );
    result(w.withdraw(veto));
  }
  const paid = w.time.elapse(ms(retry ? 0 : 15));
  result(paid);
  const frame = read();
  check(
    !w.time.backlog &&
      w.time.remainder.decimal === "5" &&
      paid.transfers.length === 2 &&
      frame.connection(key)?.id === pin.id &&
      result(w.claimAt(slot))?.owner === reservation,
    "lost receipt, material connection or reservation",
  );
  result(w.withdraw(sender));
  const held = first.resolve(frame, next)!;
  check(
    held.body === first.resolve(frame, waiting)?.body &&
      held.body !== id &&
      frame.connection(key)?.a.frame.local === held.body &&
      first.resolve(before, next)?.body === id,
    "rivet did not follow the chosen member",
  );
  for (const m of pair)
    check(other.resolve(frame, m)?.kind === "independent", "missing peer");
  check(
    !submit(selected.split).accepted && !frame.canReceive(id),
    "retired support accepted a load",
  );
  refuses(() => first.release(frame, [end]));
  if (retry) {
    check(
      provisional &&
        stale &&
        !frame.get(provisional) &&
        !submit(stale).accepted,
      "rejected successor came back on retry",
    );
    check(
      !w.edit((d) =>
        d.submit(
          port,
          "stale",
          impulse(provisional!, centre(provisional!)),
          copy,
        ),
      ).accepted,
      "provisional identity received an impulse",
    );
  }
  listener?.unsubscribe();
  const stamp = w.revision;
  check(
    view.read().tone === 4.5 &&
      ink(true)(frame).tone === 4.5 &&
      stamp === w.revision,
    "print depended on support or drawing order",
  );
  expect(view.read().x, -4);
  const later = first.release(frame, [next]);
  result(submit(later.split));
  result(w.time.elapse(ms(5)));
  const final = read();
  const freed = first.resolve(final, end)!.body;
  check(
    first.resolve(final, next)?.body === final.connection(key)?.a.frame.local &&
      final.connection(key)?.id === pin.id &&
      result(w.claimAt(slot))?.owner === reservation,
    "lost the second binding",
  );
  const values = [end, next, waiting].map((m) => {
    const p = final.get(first.resolve(final, m)!.body)!;
    return [p.x, p.y, p.angle, p.vx, p.vy, p.spin, p.mass!.mass];
  });
  result(w.set(state, { kind: "release", id: pin.id }));
  result(w.set(state, { kind: "remove", id: freed }));
  result(
    w.set(state, {
      kind: "add",
      body: { ...mount, id: selected.split.key(left.id), x: 20 },
    }),
  );
  check(
    !first.resolve(read(), end) &&
      first.resolve(final, end)?.body === freed &&
      first.resolve(read(), waiting) &&
      other.resolve(read(), pair[0]!),
    "reused name restored retired member",
  );
  result(w.dispose());
  return values;
}

const clean = tear(false),
  retried = tear(true);
clean.forEach((values, i) =>
  values.forEach((value, j) => expect(value, retried[i]![j]!)),
);

function grid(side: number) {
  const area = new Region(paper, [
    [at(0, 0), at(side, 0), at(side, side), at(0, side)],
  ]);
  const positions = Array.from({ length: side }, (_, i) => i + 0.5);
  const { division } = partitionAtSites(
    area,
    positions.flatMap((x) =>
      positions.map((y) => ({ id: Symbol(), at: at(x, y) })),
    ),
  );
  check(division, "missing grid");
  return division;
}

// The corner and the centre alone would leave a hole touching the rim.
// Opening the connecting passage in the same transaction is representable.
function window(open: boolean) {
  const division = grid(3);
  const { w, read, id, port } = setup([plate(division, 0)]);
  const stock = plateStock(read(), id, division);
  const member = (i: number) => stock.member(division.parts[i]!.id);
  const corner = member(0),
    middle = member(4);
  refuses(() => stock.release(read(), [corner, middle]));
  const selection = open ? [corner, middle, member(1)] : [middle];
  const { split } = stock.release(read(), selection);
  result(w.edit((d) => d.submit(port, "opening", separating(split), copy)));
  result(w.time.advance(1));
  const held = stock.resolve(read(), member(8))!;
  expect(held.region.contours.length, open ? 1 : 2);
  expect(read().get(held.body)!.mass!.mass, 9 - selection.length);
  result(w.dispose());
}
window(false);
window(true);

// Use a partial release as a new pattern. The long side of the rectangle
// meets two independently selectable squares.
function partAt(pattern: Pattern, x: number, y: number) {
  return pattern.parts.find((p) => locate(p.region, at(x, y)) === "material")!
    .id;
}
function threePieces() {
  const squares = grid(2);
  const { w, read, id } = setup([plate(squares, 0)]);
  const stock = plateStock(read(), id, squares);
  const top = [0.5, 1.5].map((x) => stock.member(partAt(squares, x, 1.5)));
  const { split } = stock.release(read(), top);
  result(w.dispose());
  return split.division;
}
const pattern = threePieces();
for (const [y, mass] of [
  [1.5, 1],
  [0.5, 2],
] as const) {
  const { w, read, id, port } = setup([plate(pattern, 0)]);
  const stock = plateStock(read(), id, pattern);
  const selected = stock.member(partAt(pattern, 0.5, y));
  const { split } = stock.release(read(), [selected]);
  expect(split.division.seams.length, 2);
  result(w.edit((d) => d.submit(port, "reuse", separating(split), copy)));
  result(w.time.advance(1));
  const after = read();
  const held = stock.resolve(after, stock.member(partAt(pattern, 1.5, 1.5)))!;
  expect(after.get(held.body)!.mass!.mass, 4 - mass);
  expect(after.get(stock.resolve(after, selected)!.body)!.mass!.mass, mass);
  check(
    locate(held.region, at(0.5, y)) === "exterior",
    "selected material remained",
  );
  result(w.dispose());
}

// Letting go of two already disconnected ends opens no new material.
// Remove an end first instead, and the last two still share a wall.
for (const first of [0, 1]) {
  const strip = print(3);
  const { w, read, state, id, port } = setup([plate(strip, 0)]);
  const stock = plateStock(read(), id, strip);
  const member = (i: number) => stock.member(strip.parts[i]!.id);
  function release(i: number) {
    const { split } = stock.release(read(), [member(i)]);
    result(w.edit((d) => d.submit(port, "peel", separating(split), copy)));
    result(w.time.advance(1));
    return split.division.seams.length;
  }
  release(first);
  const support = stock.resolve(read(), member(2))!.body;
  const zero = { unit: "m/s²", value: 0 } as const;
  const population = result(
    w.edit((d) =>
      flight(d, Symbol(), ballistic({ frame: "world", x: zero, y: zero })),
    ),
  );
  const { grains } = result(emitter(w, population, { lifetime: "manual" }));
  result(sprayOnBreak(w, grains, state, support, 3));
  const wall = first === 0;
  expect(release(2), wall ? 1 : 0);
  const next = w.time.elapse(ms(10));
  check(
    next.accepted && !w.time.backlog,
    "seamless separation stranded the clock",
  );
  expect(next.transfers.length, wall ? 1 : 0);
  const born = result(w.read(grains.state));
  for (let i = 0; i < 3; i++)
    check(!!born.member(i) === wall, "spray needs a newly opened wall");
  result(w.dispose());
}

for (const count of [5, 17]) {
  const cost = nativeCost(),
    pattern = print(count);
  const { w, port, read, id } = setup([plate(pattern, 0)], 10, {
    ...R,
    ...counted(R, () => cost),
  });
  const stock = plateStock(read(), id, pattern);
  const members = pattern.parts.map((p) => stock.member(p.id));
  expect(cost.bodies, 1);
  const middle = members[Math.floor(count / 2)]!;
  const { split } = stock.release(read(), [middle]);
  result(w.edit((d) => d.submit(port, "window", separating(split), copy)));
  result(w.time.advance(1));
  const held = stock.resolve(read(), members[0]!)!;
  check(
    held.body === stock.resolve(read(), members.at(-1)!)?.body &&
      held.region.contours.length === 2,
    "islands integrated independently",
  );
  expect(read().get(held.body)!.mass!.mass, count - 1);
  // A dense set of printed marks doesn't introduce corners along the
  // straight sides. The next split still needs every original member.
  for (const rectangle of held.region.contours) expect(rectangle.length, 4);
  expect(cost.bodies, 3);
  expect(cost.colliders, 3);
  const rest = stock.release(
    read(),
    members.filter((m) => m !== middle),
  );
  expect(rest.split.division.seams.length, count - 3);
  result(
    w.edit((d) =>
      d.submit(port, "all remaining", separating(rest.split), copy),
    ),
  );
  result(w.time.advance(1));
  check(
    members.every((m) => stock.resolve(read(), m)?.kind === "independent"),
    "retained an empty support",
  );
  result(w.dispose());
}
