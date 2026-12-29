import {
  createWorld,
  accepted,
  current,
  portion,
  whole,
  type Segment,
  type Location,
} from "@promptctl/candymotion";
import { result } from "./result.js";

type Rows = Float64Array;
const sameRows = (a: Rows, b: Rows) =>
  a.length === b.length && a.every((n, i) => n === b[i]);
function window(start: number, end: number): Segment<Rows, Rows> {
  return {
    start,
    end,
    read: (rows) => rows.subarray(start, end),
    replace(rows, values) {
      if (values.length !== end - start) throw Error("wrong shape");
      rows.set(values, start);
      return rows;
    },
  };
}
// One live value for one quantity. The backing provider can compact or
// reorder physical rows without changing a consumer's selection.
function population() {
  const slots = new Float64Array([11, 3, 70, 5]);
  const order = [0, 1, 2, 3];
  let preparations = 0;
  const location: Location<Rows> = {
    read: () => Float64Array.from(order, (index) => slots.at(index) ?? NaN),
    prepare(next) {
      preparations++;
      return {
        read: () => next.slice(),
        publish() {
          order.forEach((slot, i) => {
            slots[slot] = next.at(i) ?? NaN;
          });
        },
      };
    },
    retire() {},
  };
  return {
    location,
    get preparations() {
      return preparations;
    },
    relocate() {
      const before = location.read();
      order.splice(0, 4, 0, 3, 1, 2);
      order.forEach((slot, i) => {
        slots[slot] = before.at(i) ?? NaN;
      });
    },
  };
}
const ab = window(0, 2),
  bc = window(1, 3),
  cd = window(2, 4);
for (const moved of [false, true])
  for (const reverse of [false, true]) {
    const world = createWorld(Symbol());
    const packed = population();
    const width = result(world.admit(() => packed.location));
    const paint = result(world.admit(() => population().location));
    const other = result(world.admit(() => population().location));
    if (moved) packed.relocate();
    const before = world.revision;
    function pair(second: Segment<Rows, Rows>) {
      return world.edit((d) => {
        const first = () => d.patch(width, ab, new Float64Array([5, 6]));
        const last = () => d.patch(width, second, new Float64Array([9, 10]));
        if (reverse) {
          last();
          first();
        } else {
          first();
          last();
        }
        d.patch(paint, bc, new Float64Array([99, 98]));
        d.patch(other, bc, new Float64Array([8, 7]));
      });
    }
    const conflict = pair(bc);
    if (
      conflict.accepted ||
      conflict.cause !== "conflicting writes" ||
      world.revision !== before ||
      packed.preparations ||
      result(world.read(width)).join() !== "11,3,70,5" ||
      result(world.read(paint)).join() !== "11,3,70,5"
    )
      throw Error("overlap");
    const retained = result(
      world.connect(
        [
          {
            role: "rows",
            accepts: (rows: Rows) =>
              rows.join() === "11,3,70,5" || rows.join() === "5,6,9,10",
          },
        ],
        { rows: width },
      ),
    );
    result(pair(cd));
    if (
      result(world.read(width)).join() !== "5,6,9,10" ||
      packed.preparations !== 1 ||
      result(world.read(paint)).join() !== "11,99,98,5" ||
      result(world.read(other)).join() !== "11,8,7,5"
    )
      throw Error("disjoint");
    result(world.withdraw(retained));
    function writers(second: Segment<Rows, Rows>) {
      return world.edit((d) => {
        const write = (part: Segment<Rows, Rows>) =>
          d.derive(
            portion(width, part, sameRows),
            (r: Rows) => r,
            [0],
            [accepted(other, (rows) => rows, sameRows)],
            (r) => part.read(r),
          );
        if (reverse) {
          write(second);
          write(ab);
        } else {
          write(ab);
          write(second);
        }
        d.derive(
          portion(paint, bc, sameRows),
          (r: Rows) => r,
          [0],
          [accepted(other, (rows) => rows, sameRows)],
          (r) => bc.read(r),
        );
      });
    }
    const competing = writers(bc);
    if (
      competing.accepted ||
      competing.cause !== "competing writers" ||
      packed.preparations !== 1
    )
      throw Error("competing ranges");
    result(writers(cd));
    const incomplete = world.edit((d) => {
      d.derive(
        whole(other, sameRows),
        (r: Rows) => r,
        [0],
        [current(width, (rows) => rows, sameRows)],
        (r) => r,
      );
    });
    if (incomplete.accepted || incomplete.cause !== "missing producer")
      throw Error("no whole producer");
    const all = world.edit((d) => {
      d.set(width, new Float64Array(4));
      d.patch(width, bc, new Float64Array(2));
    });
    if (all.accepted || all.cause !== "conflicting writes")
      throw Error("whole and part");
  }

const world = createWorld(Symbol());
const bulk = result(
  world.install<Rows>({ id: Symbol(), initial: new Float64Array(8192) }, (v) =>
    v.slice(),
  ),
);
result(
  world.edit((d) =>
    d.patch(bulk, window(0, 4096), new Float64Array(4096).fill(7)),
  ),
);
const rows = result(world.read(bulk));
if (rows[4095] !== 7 || rows[4096] !== 0) throw Error("bulk range");
function invalid() {
  // @ts-expect-error A scalar cannot supply a column.
  world.edit((d) => d.patch(bulk, ab, 123));
}
void invalid;

for (const during of [
  "capture",
  "replace",
  "later",
  "unrelated",
  "retirement",
]) {
  const stage = createWorld(Symbol());
  const pending: Array<() => void> = [];
  const pair = result(
    stage.install({ id: Symbol(), initial: [1, 2] }, (values) => {
      if (during === "capture" || during === "retirement") pending.shift()?.();
      return values.slice();
    }),
  );
  const point = result(stage.install({ id: Symbol(), initial: 8 }));
  const other = result(
    stage.install({ id: Symbol(), initial: [0] }, (v) => {
      if (during === "later" || during === "unrelated") pending.shift()?.();
      return v.slice();
    }),
  );
  function item(start: number) {
    return {
      start,
      end: start + 1,
      replace(values: number[], next: number) {
        if (during === "replace") pending.shift()?.();
        values[this.start] = next;
        return values;
      },
    };
  }
  pending.push(() => {
    if (during === "retirement") result(stage.withdraw(pair));
    else if (during === "unrelated") result(stage.set(point, 9));
    else result(stage.edit((e) => e.patch(pair, item(1), 99)));
  });
  const changed = stage.edit((e) => {
    e.patch(pair, item(0), 7);
    e.set(other, [1]);
  });
  if (during === "retirement") {
    if (changed.accepted || changed.cause !== "inactive reference")
      throw Error("retired during selection");
  } else if (during === "unrelated") {
    if (
      !changed.accepted ||
      result(stage.read(pair)).join() !== "7,2" ||
      result(stage.read(point)) !== 9
    )
      throw Error("unrelated write");
  } else if (
    changed.accepted ||
    changed.cause !== "conflicting writes" ||
    result(stage.read(pair)).join() !== "1,99" ||
    result(stage.read(other))[0] !== 0
  )
    throw Error("lost independent write");
}
const cancelled = world.edit((e) => {
  e.patch(
    bulk,
    {
      get start() {
        result(world.dispose());
        return 0;
      },
      get end(): number {
        throw Error("read after disposal");
      },
      get replace(): never {
        throw Error("selected after disposal");
      },
    },
    3,
  );
});
if (cancelled.accepted || cancelled.cause !== "disposed world")
  throw Error("continued patch");

const packed = createWorld(Symbol());
const panel = result(
  packed.install(
    { id: Symbol(), initial: { width: 0, paint: "red" } },
    (v) => ({ ...v }),
  ),
);
const input = result(packed.install({ id: Symbol(), initial: 3 }));
interface Panel {
  width: number;
  paint: string;
}
const physical = {
  read: (p: Panel) => p.width,
  start: 0,
  end: 1,
  replace: (p: Panel, width: number) => ({ ...p, width }),
};
const appearance = {
  start: 1,
  end: 2,
  replace: (p: Panel, paint: string) => ({ ...p, paint }),
};
let runs = 0;
result(
  packed.edit((d) => {
    d.derive(
      portion(panel, physical),
      (n: number) => {
        runs++;
        return n * 2;
      },
      [0],
      [accepted(input)],
      (n) => n,
    );
  }),
);
result(packed.calculate());
result(packed.edit((d) => d.patch(panel, appearance, "blue")));
if (packed.needsCalculation || runs !== 1) throw Error("disjoint override");
result(packed.edit((d) => d.patch(panel, physical, 99)));
result(packed.calculate());
const restored = result(packed.read(panel));
if (restored.width !== 6 || restored.paint !== "blue" || Number(runs) !== 2)
  throw Error("lost physical writer");
result(packed.set(panel, { width: 1, paint: "green" }));
result(packed.calculate());
if (result(packed.read(panel)).width !== 6 || Number(runs) !== 3)
  throw Error("lost whole override");
result(packed.set(panel, { width: 6, paint: "black" }));
if (packed.needsCalculation) throw Error("woke independent producer");

// A new print starts in black. The operator can recolour the current
// sheet without asking the press to produce a new one.
for (const provider of ["value", "exact", "row"] as const) {
  const station = createWorld(Symbol());
  const widthInput = result(station.install({ id: Symbol(), initial: 3 }));
  const row = { width: 0, paint: "" };
  const print =
    provider === "value"
      ? result(
          station.install({ id: Symbol(), initial: row }, (v) => ({ ...v })),
        )
      : result(
          station.admit<typeof row>(() => ({
            read: () => row,
            continuation:
              provider === "exact" ? { exact: (v) => ({ ...v }) } : undefined,
            prepare(v) {
              const prepared = { ...v };
              return {
                read: () => ({ ...prepared }),
                publish() {
                  Object.assign(row, prepared);
                },
              };
            },
            retire() {},
          })),
        );
  const colour = result(station.install({ id: Symbol(), initial: "" }));
  let prints = 0,
    paints = 0;
  result(
    station.edit((d) => {
      d.derive(
        whole(print, (a, b) => a.width === b.width),
        (width: number) => {
          prints++;
          return { width, paint: "black" };
        },
        [0],
        [accepted(widthInput)],
        (v) => v,
      );
      d.derive(
        colour,
        (v: string) => {
          paints++;
          return v;
        },
        [0],
        [current(print, (p) => p.paint)],
        (v) => v,
      );
    }),
  );
  result(station.calculate());
  for (const paint of ["yellow", "purple"]) {
    result(station.set(print, { width: 3, paint }));
    result(station.calculate());
    if (result(station.read(colour)) !== paint || prints !== 1)
      throw Error("stale colour or extra printing");
    result(station.set(print, { width: 3, paint }));
    if (station.needsCalculation) throw Error("equal selections");
  }
  result(station.set(print, { width: 9, paint: "green" }));
  result(station.calculate());
  if (
    paints !== 4 ||
    Number(prints) !== 2 ||
    result(station.read(colour)) !== "black"
  )
    throw Error("missed replacement print");

  // The press sees a new width through its input in the same edit. Its
  // result is still black, so the transient yellow must not repaint.
  result(
    station.edit((d) => {
      d.set(print, { width: 3, paint: "yellow" });
      d.set(widthInput, 4);
    }),
  );
  result(station.calculate());
  if (
    Number(prints) !== 3 ||
    Number(paints) !== 4 ||
    result(station.read(print)).width !== 4 ||
    result(station.read(colour)) !== "black"
  )
    throw Error("painted an intermediate colour");

  result(station.dispose());
}

const feedback = createWorld(Symbol());
const size = result(
  feedback.install(
    { id: Symbol(), initial: { width: 3, paint: "blue" } },
    (p) => ({ ...p }),
  ),
);
let clamps = 0;
result(
  feedback.edit((d) => {
    d.derive(
      portion(size, physical),
      (n: number) => {
        clamps++;
        return Math.min(6, n);
      },
      [0],
      [accepted(size, (p) => p.width)],
      (n) => n,
    );
  }),
);
result(feedback.calculate());
for (const paint of ["blue", "red"]) {
  result(feedback.set(size, { width: 3, paint }));
  const revision = feedback.revision;
  result(feedback.calculate());
  if (
    feedback.needsCalculation ||
    feedback.revision !== revision ||
    clamps !== 1
  )
    throw Error("paint woke width");
}
result(feedback.set(size, { width: 8, paint: "red" }));
if (!feedback.needsCalculation) throw Error("missed override");
result(feedback.calculate());
if (result(feedback.read(size)).width !== 6 || Number(clamps) !== 2)
  throw Error("missed clamp");
