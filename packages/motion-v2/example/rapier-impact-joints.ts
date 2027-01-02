import {
  createTimedWorld,
  fracturePlate,
  locate,
  plateFrame,
  Region,
  worldPoint,
  type Point,
} from "@promptctl/candymotion";
import {
  assembly,
  captureLoad,
  loadRapier,
  onCarrier,
  separating,
  type AssemblyFrame,
} from "@promptctl/candymotion/rapier";
import { ms } from "./drive.js";
import { result } from "./result.js";

const R = await loadRapier();
const stock = Symbol("stock");
const at = (x: number, y: number): Point<typeof stock> => ({
  frame: stock,
  x,
  y,
});
const pane = new Region(stock, [[at(0, 0), at(4, 0), at(4, 2), at(0, 2)]]);
const pattern = fracturePlate(pane, at(1, 1), {
  kind: "through",
  direction: [1, 0],
});
if (!pattern) throw Error("expected a horizontal cut");
const division = pattern;
function check(ok: boolean, message: string): asserts ok {
  if (!ok) throw Error(message);
}

function setup(scale: number, angle = 0) {
  const w = createTimedWorld(Symbol(), { unit: "simulation ms", value: 10 });
  const names = [Symbol("left"), Symbol("right")];
  const [state, port] = result(
    w.edit((d) =>
      assembly(d, R, {
        gravity: { x: 0, y: 0 },
        bodies: names.map((id, i) => ({
          id,
          x: (2 + 4 * i * Math.cos(angle)) * scale,
          y: (1 + 4 * i * Math.sin(angle)) * scale,
          angle,
          shape: { kind: "plate" as const, region: pane, metresPerUnit: scale },
          motion: { kind: "dynamic" as const, density: 1, vx: 1 },
        })),
      }),
    ),
  );
  const read = () => result(w.read(state));
  const a = read().member(names[0]!)!,
    b = read().member(names[1]!)!;
  const key = Symbol("pin");
  return { w, state, port, read, a, b, key };
}

function pinTrial(scale: number, shared: boolean, angle = 0) {
  const { w, state, port, read, a, b, key } = setup(scale, angle);
  const marks = [at(4, shared ? 1 : 0.5), at(0, shared ? 1 : 0.5)];
  const frame = plateFrame(pane, scale);
  result(
    w.set(state, {
      kind: "pin",
      key,
      contacts: false,
      a: frame.on(a, marks[0]!),
      b: frame.on(b, marks[1]!),
    }),
  );
  const pin = read().connection(key)!;
  const splits = [onCarrier(a, division), onCarrier(b, division)];
  const actions = splits.map((split) => separating(split));
  result(
    w.edit((d) => {
      for (const [i, action] of actions.entries())
        d.submit(port, String(i), action, captureLoad);
    }),
  );
  const owners = marks.map((mark) =>
    division.parts.filter(({ region }) =>
      ["boundary", "material"].includes(locate(region, mark)),
    ),
  );
  check(
    owners.every((parts) => parts.length === (shared ? 2 : 1)),
    "distinct material ownership",
  );
  let selected = owners.map((parts) => parts[0]!.id);
  if (shared) {
    const before = read(),
      revision = w.revision;
    check(!w.time.elapse(ms(13)).accepted, "a shared pin requires a choice");
    check(
      read() === before && w.revision === revision && w.time.tick.value === 0,
      "ambiguous solve leaves the donor intact",
    );
    const choose = (i: number, part: (typeof selected)[number]) =>
      result(
        w.set(state, {
          kind: "follow",
          id: pin.id,
          split: splits[i]!,
          part,
          at: marks[i]!,
        }),
      );
    choose(0, selected[0]!);
    choose(1, selected[1]!);
    let saw = false;
    const veto = result(
      w.connect(
        [
          {
            role: "plate",
            accepts: (f: AssemblyFrame) => {
              if (f.get(a)) return true;
              saw =
                f.connection(key)?.id === pin.id &&
                splits.every((s, i) => !!f.member(s.key(selected[i]!)));
              return false;
            },
          },
        ],
        { plate: state },
      ),
    );
    const accepted = read(),
      rev = w.revision;
    const denied = w.time.elapse(ms(0));
    check(
      !denied.accepted && saw && read() === accepted && w.revision === rev,
      "late veto preserves both donors and the pin",
    );
    check(
      w.time.backlog === 1 && w.time.remainder.decimal === "3",
      "refused time remains owed",
    );
    result(w.withdraw(veto));
    selected = [owners[0]![1]!.id, selected[1]!];
    choose(0, selected[0]!);
    result(w.time.elapse(ms(0)));
  } else result(w.time.elapse(ms(13)));
  const after = read(),
    link = after.connection(key)!;
  check(
    w.time.tick.value === 1 && w.time.remainder.decimal === "3",
    "one accepted interval",
  );
  check(
    link.id === pin.id && link.kind === "pin",
    "the joint retains its identity",
  );
  const children = splits.map((s, i) => after.member(s.key(selected[i]!))!);
  check(
    link.a.frame.local === children[0] && link.b.frame.local === children[1],
    "each end follows its selected material",
  );
  const wa = worldPoint(after.get(children[0]!)!, link.a),
    wb = worldPoint(after.get(children[1]!)!, link.b);
  check(
    Math.hypot(wa.x - wb.x, wa.y - wb.y) < 0.001,
    "world anchors still meet",
  );
  check(
    !after.get(a) &&
      !after.get(b) &&
      actions.every((action) => after.applied(action)),
    "both donors retired together",
  );
  const vx = after.get(children[1]!)!.vx;
  result(
    w.edit((d) =>
      d.submit(
        port,
        "impulse",
        {
          target: { id: children[0]!, accepts: "N s" },
          at: link.a,
          x: { unit: "N s", value: 1 },
          y: { unit: "N s", value: 0 },
        },
        captureLoad,
      ),
    ),
  );
  result(w.time.advance(1));
  check(
    Math.abs(read().get(children[1]!)!.vx - vx) > 0.01,
    "the retained joint transmits an impulse",
  );
  result(w.dispose());
}

pinTrial(1, false);
pinTrial(0.5, false);
pinTrial(1, true);
pinTrial(0.5, false, 0.37);
pinTrial(1, true, 0.37);

// The solver may round these two anchors to the same native coordinate.
// A pin still belongs to the material side selected by its exact stock mark.
for (const side of [-1, 1]) {
  const { w, state, port, read, a, b, key } = setup(1);
  const mark = at(0.5, 1 + side * Number.EPSILON);
  const owner = division.parts.find(
    ({ region }) => locate(region, mark) === "material",
  );
  check(!!owner, "the near-seam mark has a unique owner");
  const split = onCarrier(a, division);
  const anchor = plateFrame(pane, 1).on(a, mark);
  result(
    w.set(state, {
      kind: "pin",
      key,
      contacts: false,
      a: { frame: { local: b }, x: anchor.x - 4, y: anchor.y },
      b: anchor,
    }),
  );
  const pin = read().connection(key)!;
  result(
    w.edit((d) => d.submit(port, "break", separating(split), captureLoad)),
  );
  result(w.time.advance(1));
  const link = read().connection(key)!;
  check(
    link.id === pin.id &&
      link.a.frame.local === b &&
      link.b.frame.local === read().member(split.key(owner.id)),
    "exact mark selects the right child at a single departing end",
  );
  result(w.dispose());
}

// A body offset alone cannot identify material. Equal projected coordinates
// from another stock frame or scale cannot identify it either.
for (const declaration of [
  "body",
  "foreign",
  "scale",
  "other split",
  "stock",
] as const) {
  const { w, state, port, read, a, b, key } = setup(1);
  const mark = at(2, 1);
  const simple = fracturePlate(pane, at(1, 1));
  check(!!simple, "simple split");
  const split = onCarrier(a, simple);
  const foreign = Symbol("foreign");
  const foreignPane = new Region(foreign, [
    [
      { frame: foreign, x: 0, y: 0 },
      { frame: foreign, x: 4, y: 0 },
      { frame: foreign, x: 4, y: 2 },
      { frame: foreign, x: 0, y: 2 },
    ],
  ]);
  const point =
    declaration === "stock"
      ? plateFrame(pane, 1).on(a, mark)
      : declaration === "foreign"
        ? plateFrame(foreignPane, 1).on(a, { frame: foreign, x: 2, y: 1 })
        : declaration === "scale"
          ? plateFrame(pane, 2).on(a, mark)
          : { frame: { local: a }, x: 0, y: 0 };
  result(
    w.set(state, {
      kind: "pin",
      key,
      contacts: false,
      a: point,
      b: { frame: { local: b }, x: -4, y: 0 },
    }),
  );
  const pin = read().connection(key)!;
  const owner = simple.parts.find(
    ({ region }) => locate(region, mark) === "material",
  )!;
  if (declaration === "other split") {
    const other = onCarrier(a, simple);
    result(
      w.set(state, {
        kind: "follow",
        id: pin.id,
        split: other,
        part: owner.id,
        at: mark,
      }),
    );
  }
  result(
    w.edit((d) => d.submit(port, "break", separating(split), captureLoad)),
  );
  const before = read(),
    revision = w.revision;
  const attempt = w.time.elapse(ms(13));
  if (declaration !== "stock") {
    check(
      !attempt.accepted &&
        read() === before &&
        w.revision === revision &&
        w.time.backlog === 1 &&
        w.time.remainder.decimal === "3",
      "unassociated anchor leaves time and donor intact",
    );
    result(
      w.set(state, {
        kind: "follow",
        id: pin.id,
        split,
        part: owner.id,
        at: mark,
      }),
    );
    result(w.time.elapse(ms(0)));
  } else result(attempt);
  const child = read().member(split.key(owner.id))!;
  check(
    read().connection(key)?.a.frame.local === child,
    "the declared material is retained",
  );
  const second = onCarrier(child, owner.region, at(3, 1));
  check(!!second, "second cut");
  result(
    w.edit((d) => d.submit(port, "second", separating(second), captureLoad)),
  );
  result(w.time.advance(1));
  const link = read().connection(key)!;
  check(
    link.id === pin.id &&
      !read().get(child) &&
      !!read().get(link.a.frame.local),
    "material association survives a second cut",
  );
  result(w.dispose());
}

// Capture reads a supplied coordinate once, then checks the material mark
// against that snapshot. A changed projection must not retain the mark.
for (const projection of ["stable", "recycled", "changed"] as const) {
  const { w, state, port, read, a, b, key } = setup(1);
  const declared = plateFrame(pane, 1).on(a, at(1.5, 1));
  let reads = 0;
  const supplied =
    projection === "changed"
      ? { ...declared, x: declared.x + 0.25 }
      : {
          ...declared,
          get x() {
            reads++;
            return (
              declared.x + (projection === "recycled" && reads > 1 ? 1 : 0)
            );
          },
        };
  result(
    w.set(state, {
      kind: "pin",
      key,
      contacts: false,
      a: supplied,
      b: { frame: { local: b }, x: -4, y: 0 },
    }),
  );
  check(projection === "changed" || reads === 1, "read the provider once");
  const pin = read().connection(key)!;
  const simple = fracturePlate(pane, at(1, 1));
  check(!!simple, "simple split");
  const split = onCarrier(a, simple);
  result(
    w.edit((d) => d.submit(port, "break", separating(split), captureLoad)),
  );
  const attempt = w.time.elapse(ms(13));
  if (projection === "changed") {
    check(!attempt.accepted, "a changed projection loses its material mark");
    result(w.set(state, { kind: "release", id: pin.id }));
    result(w.time.elapse(ms(0)));
  } else {
    result(attempt);
    const owner = simple.parts.find(
      ({ region }) => locate(region, at(1.5, 1)) === "material",
    )!;
    check(
      read().connection(key)?.a.frame.local ===
        read().member(split.key(owner.id)),
      "the captured material mark follows its owner",
    );
  }
  result(w.dispose());
}

// A fixed joint cannot be silently converted into a pin or discarded.
{
  const { w, state, port, read, a, b, key } = setup(1);
  const frame = plateFrame(pane, 1);
  result(
    w.set(state, {
      kind: "fasten",
      key,
      contacts: false,
      angle: 0,
      a: frame.on(a, at(4, 0.5)),
      b: frame.on(b, at(0, 0.5)),
    }),
  );
  const link = read().connection(key)!;
  const split = onCarrier(a, division);
  result(
    w.edit((d) => d.submit(port, "break", separating(split), captureLoad)),
  );
  const before = read();
  check(
    !w.time.elapse(ms(13)).accepted && read() === before,
    "fixed joint requires explicit resolution",
  );
  result(w.set(state, { kind: "release", id: link.id }));
  result(w.time.elapse(ms(0)));
  check(
    !read().get(a) && !read().connection(key) && w.time.tick.value === 1,
    "release permits retry",
  );
  result(w.dispose());
}
