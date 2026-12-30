import {
  captureTick,
  createWorld,
  fixedMoment,
  sampleField,
  type Field,
  type Point,
  type Quantity,
  type Tick,
  type WorldVector,
} from "@promptctl/candymotion";
import { result } from "./result.js";

const strength = { unit: "A·m²" as const, value: 5 };
const pull = fixedMoment(strength);
strength.value = 25;
const when: Tick = { unit: "simulation tick", value: 7 };
const at: Point<"world"> = { frame: "world", x: 0.5, y: 0 };
const cue: Field<Quantity<"T/m">> = {
  sample(probe, time) {
    if (probe.x !== 0.5 || time.value !== 7)
      throw Error("expected the declared magnetic measurement");
    return { unit: "T/m", value: -0.4 };
  },
};
const direct = pull(sampleField(cue, at, when));
if (direct.unit !== "N" || direct.value !== -2)
  throw Error("fixed force ignored the selected derivative");

const world = createWorld(Symbol("Fixed force meter"));
const source = result(
  world.install(
    { id: Symbol("Derivative source"), initial: cue },
    (value) => value,
  ),
);
const point = result(
  world.install({ id: Symbol("Probe"), initial: at }, (value) =>
    Object.freeze({ ...value }),
  ),
);
const tick = result(
  world.install({ id: Symbol("Sample tick"), initial: when }, captureTick),
);
const derivative = Symbol("Derivative role");
class Provider {
  get [derivative]() {
    return source;
  }
  get point() {
    return point;
  }
  get tick() {
    return tick;
  }
  get flux(): never {
    throw Error("the fixed meter selected the unrelated flux");
  }
}
const meter = result(
  world.bind(
    pull,
    [derivative, "point", "tick"],
    new Provider(),
    (field, probe, time) => sampleField(field, probe, time),
  ),
);
const bound = result(world.evaluate(meter));
if (bound.unit !== "N" || bound.value !== direct.value)
  throw Error("the bound force disagrees with the direct derivative");
result(world.dispose());
if (bound.value !== -2)
  throw Error("disposing the provider changed a retained force");

function refuses(run: () => unknown) {
  try {
    run();
  } catch {
    return;
  }
  throw Error("expected invalid magnetic input to refuse");
}
refuses(() => pull({ unit: "T/m", value: NaN }));
refuses(() => {
  // @ts-expect-error A tesla reading does not supply a T/m derivative.
  pull({ unit: "T", value: -0.4 });
});
refuses(() => {
  // @ts-expect-error A string is not a component value.
  pull({ unit: "T/m", value: "0.4" });
});
function incompatible(flux: Field<WorldVector<"T">>) {
  // @ts-expect-error A world vector cannot substitute for the axial derivative.
  pull(sampleField(flux, at, when));
}
void incompatible;
