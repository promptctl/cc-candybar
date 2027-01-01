import {
  accepted,
  createTimedWorld,
  plateFrame,
  Region,
  type Point,
} from "@promptctl/candymotion";
import {
  assembly,
  loadRapier,
  ratedImpact,
  type AssemblyFrame,
  type Body,
} from "@promptctl/candymotion/rapier";
import { result } from "./result.js";

const R = await loadRapier();
const stock = Symbol("scored panel");
const at = (x: number, y: number): Point<typeof stock> => ({
  frame: stock,
  x,
  y,
});
const region = new Region(stock, [[at(0, 0), at(4, 0), at(4, 2), at(0, 2)]]);
const panel = Symbol("panel"),
  catchKey = Symbol("catch"),
  follower = Symbol("follower");
const bodies: Body[] = [
  {
    id: panel,
    x: 2,
    y: 1,
    friction: 0,
    shape: { kind: "plate", region, metresPerUnit: 1 },
    motion: { kind: "dynamic", density: 1, vy: -2 },
  },
  {
    id: Symbol("anvil"),
    x: 2,
    y: -0.25,
    friction: 0,
    shape: { kind: "box", halfWidth: 0.125, halfHeight: 0.25 },
    motion: { kind: "fixed" },
  },
  {
    id: follower,
    x: 2,
    y: 1,
    sensor: true,
    shape: { kind: "box", halfWidth: 0.01, halfHeight: 0.01 },
    motion: { kind: "dynamic", density: 1, vy: -2 },
  },
];

for (const limit of [15, 17])
  for (const veto of [false, true]) {
    const w = createTimedWorld(Symbol(), { unit: "simulation ms", value: 10 });
    const [state] = result(
      w.edit((d) => assembly(d, R, { gravity: { x: 0, y: 0 }, bodies })),
    );
    const read = () => result(w.read(state));
    const id = read().member(panel)!,
      other = read().member(follower)!;
    result(
      w.set(state, {
        kind: "pin",
        key: catchKey,
        contacts: false,
        a: plateFrame(region, 1).on(id, at(2, 1)),
        b: { frame: { local: other }, x: 0, y: 0 },
      }),
    );
    const pin = read().connection(catchKey)!.id;
    const ticks: number[] = [];
    result(
      w.watch(
        [
          accepted(
            state,
            (f) => ratedImpact(f.impacts, id, { unit: "N s", value: limit }),
            Object.is,
          ),
        ],
        (hit) => hit,
        ({ result: hit, tick }) => {
          if (hit) ticks.push(tick.value);
        },
      ),
    );
    const driver = result(
      w.control(
        [
          accepted(
            state,
            (f) =>
              !!f.connection(catchKey) &&
              !!ratedImpact(f.impacts, id, { unit: "N s", value: limit }),
          ),
        ],
        (hit) => hit,
        ({ result: hit }, respond) => {
          if (hit) respond((d) => d.set(state, { kind: "release", id: pin }));
        },
      ),
    );
    let blocked = veto;
    result(
      w.connect(
        [
          {
            role: "panel",
            accepts: (f: AssemblyFrame) => !blocked || !f.impacts.length,
          },
        ],
        { panel: state },
      ),
    );
    const first = w.time.advance(1);
    if (veto) {
      if (first.accepted || ticks.length || !read().connection(catchKey))
        throw Error("refused strike escaped");
      blocked = false;
      result(w.time.advance(0));
    } else result(first);
    result(w.time.advance(1));
    if (driver.failure) throw driver.failure.error;
    if (!read().get(id) || read().member(panel) !== id)
      throw Error("latch must not divide the panel");
    if (!!read().connection(catchKey) !== (limit === 17))
      throw Error(`catch at ${limit} N s`);
    if (ticks.length !== (limit === 15 ? 1 : 0))
      throw Error("independent reader delivery");
    result(w.dispose());
  }
