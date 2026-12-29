import {
  accepted,
  current,
  createTimedWorld,
  type Attribute,
  type Face,
  type Trace,
} from "@promptctl/candymotion";
import { step } from "./drive.js";
import { result } from "./result.js";

const scope = Symbol("stage"),
  sheet = Symbol("sheet"),
  front = Symbol("front"),
  back = Symbol("back");
type Panel = Attribute<Face<typeof sheet>, number> & { readonly paint: string };
function panelWith(width: number, paint: string, other = 17): Panel {
  return Object.freeze({
    representation: sheet,
    domain: "face" as const,
    paint,
    read: (selection: Face<typeof sheet>) => {
      if (selection.id === front) return width;
      if (selection.id === back) return other;
      throw Error("unknown face");
    },
  });
}
const select = (id: symbol) => (panel: Panel) =>
  panel.read({ representation: sheet, domain: "face", id });
const width = select(front);
for (const copy of [false, true]) {
  const world = createTimedWorld(scope, step);
  const panel = result(
    world.install(
      {
        id: sheet,
        initial: panelWith(3, "blue"),
      },
      (p) => (copy ? Object.freeze({ ...p }) : p),
    ),
  );
  const area = result(world.install({ id: Symbol(), initial: 0 }));
  const open = result(world.install({ id: Symbol(), initial: false }));
  const label = result(world.install({ id: Symbol(), initial: "unused" }));
  const available = {
    width: accepted(panel, width),
    label: accepted(label),
    get other() {
      throw Error("unselected domain");
    },
  };
  let measured = 0,
    checked = 0;
  const [producer, gate] = result(
    world.edit((d) => {
      const producer = d.derive(
        area,
        (n: number) => {
          measured++;
          return n * 2;
        },
        ["width"],
        available,
        (n) => n,
      );
      const gate = d.evolve(
        [open],
        {
          initial: 0,
          evolve(p, n: number) {
            checked++;
            return {
              next: p + 1,
              output: [n >= 10],
              needs: [
                { kind: "change", input: "area", cause: "uncovered opening" },
              ],
            };
          },
        },
        ["area"],
        { area: current(area) },
        (n) => n,
      );
      return [producer, gate] as const;
    }),
  );
  result(world.withdraw(label));
  const query = result(
    world.bind(
      (v: readonly [number, number]) => v,
      ["face", "coverage"],
      { face: panel, coverage: area },
      (p, v) => [width(p), v],
    ),
  );
  const changes: Trace<typeof scope>[] = [];
  result(
    world.trace([accepted(panel, width), accepted(area)], (record) =>
      changes.push(record),
    ),
  );
  result(world.time.advance(1));
  const first = world.evaluate(query);
  const old = result(first);
  function view() {
    const snapshot = world.inspect(),
      state = result(snapshot);
    const reader = state.work.find((c) => c.owner === gate);
    const writer = state.work.find((c) => c.owner === producer);
    if (
      reader?.inputs[0]?.endpoint !== area ||
      reader.inputs[0].when !== "current" ||
      reader.waits[0]?.role !== "area" ||
      writer?.inputs.length !== 1 ||
      writer.inputs[0]?.endpoint !== panel ||
      writer.outputs[0]?.target !== area
    )
      throw Error("lost physical dependency");
    return { writer: writer.trigger, reader: reader.trigger, wake: state.wake };
  }
  if (old.join() !== "3,6" || view().wake || result(world.read(open)))
    throw Error("initial coverage");
  for (const data of [
    panelWith(3, "blue"),
    panelWith(3, "red"),
    panelWith(3, "red", 21),
  ]) {
    result(world.set(panel, data));
    const revision = world.revision;
    result(world.time.advance(30));
    if (
      view().wake ||
      world.revision !== revision ||
      changes.at(-1)?.changed.length ||
      checked !== 1 ||
      measured !== 1
    )
      throw Error("presentation woke physical gate");
  }
  if (select(back)(result(world.read(panel))) !== 21)
    throw Error("lost other face");
  const edit = world.set(panel, panelWith(4, "red", 21));
  result(edit);
  const pending = view();
  const between = world.evaluate(query);
  if (
    between.revision !== edit.revision ||
    result(between).join() !== "4,6" ||
    pending.writer?.kind !== "input" ||
    pending.writer.role !== "width" ||
    pending.reader ||
    pending.wake?.tick.value !== 92
  )
    throw Error("lost earlier published area");
  const pure = world.calculate();
  result(pure);
  const waiting = view();
  const changed = changes.at(-1);
  if (
    waiting.writer ||
    waiting.reader?.kind !== "input" ||
    waiting.reader.role !== "area" ||
    !waiting.wake ||
    result(world.evaluate(query)).join() !== "4,8" ||
    changed?.revision !== pure.revision ||
    changed.changed.join() !== "1" ||
    changed.assignments[0]?.origin?.owner !== producer ||
    checked !== 1
  )
    throw Error("cannot explain current area");
  result(world.time.advance(1));
  if (
    view().wake ||
    result(world.read(open)) ||
    Number(checked) !== 2 ||
    Number(measured) !== 2 ||
    old.join() !== "3,6" ||
    result(world.evaluate(query)).join() !== "4,8"
  )
    throw Error("waiting condition kept world active");
  // The condition can be satisfied and the world can still rest.
  result(world.set(panel, panelWith(5, "red", 21)));
  result(world.time.advance(1));
  const opened = world.evaluate(query);
  if (
    result(opened).join() !== "5,10" ||
    !result(world.read(open)) ||
    view().wake ||
    Number(checked) !== 3 ||
    Number(measured) !== 3 ||
    result(between).join() !== "4,6" ||
    opened.revision === between.revision
  )
    throw Error("threshold did not wake and settle");
  result(world.dispose());
  if (old.join() !== "3,6" || result(opened).join() !== "5,10")
    throw Error("lost retained observations");
}
