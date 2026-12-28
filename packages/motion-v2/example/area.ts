import {
  createWorld,
  type Operation,
  type Outcome,
} from "@promptctl/candymotion";

function result<T>(outcome: Outcome<T>) {
  if (!outcome.accepted) throw Error(outcome.cause);
  return outcome.result;
}

const area: Operation<readonly [number, number], number> = ([w, h]) => w * h;
const panel: Operation<{ width: number; height: number }, number> = ({
  width,
  height,
}) => area([width, height]);
for (const reverse of [false, true]) {
  const world = createWorld(Symbol("panel"));
  const pending: Array<() => void> = [];
  function dimension(n: number) {
    return result(
      world.install({ id: Symbol(), initial: { n, paint: "blue" } }, (v) => {
        pending.shift()?.();
        return { ...v };
      }),
    );
  }
  const width = dimension(3),
    height = dimension(4);
  const query = result(
    reverse
      ? world.bind(area, ["height", "width"], { width, height }, (h, w) => [
          w.n,
          h.n,
        ])
      : world.bind(area, ["width", "height"], { width, height }, (w, h) => [
          w.n,
          h.n,
        ]),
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
  if (result(old) !== 12 || old.revision !== selected)
    throw Error("mixed area " + result(old));
  const after = world.evaluate(query);
  if (
    result(after) !== 72 ||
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
    result(last) !== 72 ||
    last.revision !== after.revision ||
    world.evaluate(query).accepted
  )
    throw Error("retired input");
}
