import type {
  Assembly,
  Local,
  Receiving,
  Requirement,
  Tick,
} from "@promptctl/candymotion";
import { copyLoad, type Load } from "./solar-mechanics.js";
import { deliver, exposure, light } from "./solar-pressure.js";
import type { Surface } from "./solar-types.js";
import type { Beam } from "./sunshine.js";

const usable: Requirement<"surface", Surface> = {
  role: "surface",
  accepts: ({ projectedArea }) =>
    Number.isFinite(projectedArea.value) && projectedArea.value >= 0,
};

export function aim<W extends symbol>(
  d: Pick<Assembly<W, true>, "install" | "derive" | "connect" | "contribute">,
  selected: Surface,
  beam: Beam,
  time: Tick,
  recipient: Receiving<W, Load> | Local<Receiving<W, Load>>,
) {
  const { surface, tick, load, law, force } = exposure(d, selected, beam, time);
  const check = d.connect([usable], { surface });
  const sender = d.contribute(
    recipient,
    light,
    deliver,
    ["force"],
    { force },
    (f) => f,
    copyLoad,
  );
  return [surface, tick, load, law, check, sender] as const;
}
