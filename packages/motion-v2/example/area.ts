import { createWorld, type Operation } from "@promptctl/candymotion";

import { result } from "./result.js";

const area: Operation<readonly [number, number], number> = ([w, h]) => w * h;
const panel: Operation<{ width: number; height: number }, number> = ({
  width,
  height,
}) => area([width, height]);
for (const external of [false, true])
  for (const reverse of [false, true]) {
    const world = createWorld(Symbol("panel"));
    const pending: Array<() => void> = [];
    function dimension(n: number) {
      if (external && (reverse ? n === 3 : n === 4)) {
        let stored = { n, paint: "blue" },
          alive = true;
        return result(
          world.admit(() => ({
            read() {
              if (!alive) throw Error("read after retirement");
              return { ...stored };
            },
            prepare(next: typeof stored) {
              return {
                read: () => ({ ...next }),
                publish() {
                  stored = { ...next };
                },
              };
            },
            retire() {
              alive = false;
            },
          })),
        );
      }
      return result(
        world.install({ id: Symbol(), initial: { n, paint: "blue" } }, (v) => {
          pending.shift()?.();
          return { ...v };
        }),
      );
    }
    const width = dimension(3),
      height = dimension(4);
    const measure = (dimensions: readonly [number, number]) => ({
      dimensions,
      value: area(dimensions),
    });
    const query = result(
      reverse
        ? world.bind(
            measure,
            ["height", "width"],
            { width, height },
            (h, w) => [w.n, h.n],
          )
        : world.bind(
            measure,
            ["width", "height"],
            { width, height },
            (w, h) => [w.n, h.n],
          ),
    );
    const physical = result(
      world.bind(panel, [0, 1], [width, height], (w, h) => ({
        width: w.n,
        height: h.n,
      })),
    );
    result(world.set(width, { n: 3, paint: "red" }));
    if (result(world.evaluate(physical)) !== 12 || area([3, 4]) !== 12)
      throw Error("paint changed area");
    const selected = world.revision;
    pending.push(() =>
      result(
        world.edit((d) => {
          d.set(width, { n: 8, paint: "red" });
          d.set(height, { n: 9, paint: "blue" });
        }),
      ),
    );
    const old = world.evaluate(query);
    const first = result(old);
    if (
      first.value !== 12 ||
      first.dimensions[0] !== 3 ||
      first.dimensions[1] !== 4 ||
      old.revision !== selected
    )
      throw Error("mixed dimensions");
    const after = world.evaluate(query);
    if (
      result(after).value !== 72 ||
      result(after).dimensions[0] !== 8 ||
      result(after).dimensions[1] !== 9 ||
      after.revision !== selected + 1 ||
      result(world.evaluate(physical)) !== 72
    )
      throw Error("skipped change");

    pending.push(() =>
      result(
        world.edit((d) => {
          d.withdraw(query);
          d.withdraw(physical);
          d.withdraw(reverse ? width : height);
        }),
      ),
    );
    const last = world.evaluate(query);
    if (
      result(last).value !== 72 ||
      last.revision !== after.revision ||
      world.evaluate(query).accepted
    )
      throw Error("retired input");
  }
