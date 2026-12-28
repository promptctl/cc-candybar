import {
  createWorld,
  type Segment,
  type Location,
} from "@promptctl/candymotion";
import { result } from "./result.js";

type Rows = Float64Array;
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
