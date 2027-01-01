import { seedByCodePoint, seedIndex } from "../../../src/utils/seed";
import { budget } from "./fit";
import { library } from "../studio/curve-library";
import { allExits, allEntries } from "./effects";
import { orders, type Order } from "./order";
import type { Values } from "./parameters";
import type { Quantity, Ramps } from "./ramps";

const orderNames = Object.keys(orders) as Order[];
const curves = Object.values(library);
const bounded = curves.filter((c) => c.kind === "cubic" && c.y1 >= 0 && c.y1 <= 1 && c.y2 >= 0 && c.y2 <= 1);
type Fixed = { segmentCount?: number; oneAtATime?: boolean; exitOneAtATime?: boolean };

// Named draws keep the other controls stable when a setting is added.
// Use the same units and curve names as an edited preset.
export function randomSettings(seed: number, fixed: Fixed = {}) {
  const index = (name: string, count: number) => seedIndex(seedByCodePoint(seed, "settings/" + name), count);
  const pick = <T>(name: string, options: readonly T[]) => options[index(name, options.length)]!;
  const segmentCount = fixed.segmentCount ?? pick("count", [0, 12, 18, 24, 36, 48]);
  // Long serial runs can take tens of seconds. Favor overlapping starts
  // on dense layouts and quicker landings on the occasional serial pass.
  const exitOneAtATime = fixed.exitOneAtATime ?? (segmentCount <= 18 && index("exitSerial", 5) === 0);
  const oneAtATime = fixed.oneAtATime ?? (segmentCount <= 18 && index("serial", 5) === 0);

  // Give each panel at least one curve, then roll the other controls independently.
  const focus = new Set([
    // Timing applies regardless of the chosen effect.
    exitOneAtATime ? "shatterMotion" : pick("shatter/focus", ["shatter", "shatterMotion", "shatterStagger"]),
    oneAtATime ? "assembleMotion" : pick("assemble/focus", ["assemble", "assembleMotion"]),
    pick("pieces/focus", ["pieces", "travel", "energy"]),
    pick("gather/focus", ["gatherPieces", "gatherTravel", "gatherEnergy"]),
    pick("exitScramble/focus", ["exitScrambleSpeed", "exitDuration", "exitHold"]),
    pick("scramble/focus", ["scrambleSpeed", "duration", "hold"]),
    pick("scene/focus", ["speed", "gravity", "tokens"]),
  ]);
  const active = (key: string) => focus.has(key) || index(key + "/active", 4) !== 0;
  const curve = (key: string, choices = curves) => ({ ...pick(key + "/curve", choices) });
  const ramps: Ramps = {};

  function value(key: Quantity, options: number[], from = pick(key, options)) {
    if (active(key)) {
      const to = pick(key + "/to", options.filter((v) => v !== from));
      // Reserve overshoot for ranges with room to swing without crossing
      // zero. Token readings also need to stay inside their budget.
      const needsBounds = key === "tokens" || from > 1.5 * to || to > 2 * from;
      ramps[key] = { to, curve: curve(key, needsBounds ? bounded : curves) };
    }
    return from;
  }

  const starts = segmentCount >= 36 ? [1.5, 1.75, 2] : [.75, 1, 1.25, 1.5, 1.75, 2];
  const stagger = [0, 0, 0, 1, 2, 3, 5];
  const pieces = [0, 4, 8, 16, 32, 64, 96, 128];
  const travel = [.35, .6, .8, 1, 1.25, 1.5, 2];
  const energy = [.5, .75, 1, 1.25, 1.5, 1.75];
  const rates = [15, 24, 30, 45, 60, 75, 90];
  const durations = [.3, .5, .7, .9, 1.2, 1.6];
  const holds = [0, .08, .16, .24, .32, .5];
  return {
    seed, segmentCount, oneAtATime, exitOneAtATime,
    shatterEffect: pick("shatterEffect", allExits),
    assembleEffect: pick("assembleEffect", allEntries),
    shatterOrder: pick("shatterOrder", orderNames),
    shatter: value("shatter", starts),
    shatterMotion: value("shatterMotion", exitOneAtATime ? [2, 3, 4] : [.65, .85, 1, 1.25, 1.5, 2, 3]),
    shatterStagger: value("shatterStagger", stagger),
    pieces: value("pieces", pieces),
    travel: value("travel", travel),
    energy: value("energy", energy),
    exitScramble: index("exitScramble", 3) === 0,
    exitScrambleSpeed: value("exitScrambleSpeed", rates),
    exitDuration: value("exitDuration", durations),
    exitHold: value("exitHold", holds),
    gatherPieces: value("gatherPieces", pieces),
    gatherTravel: value("gatherTravel", travel),
    gatherEnergy: value("gatherEnergy", energy),
    assembleOrder: pick("assembleOrder", orderNames),
    assemble: value("assemble", starts),
    assembleMotion: value("assembleMotion", oneAtATime ? [2, 3, 4] : [.6, .8, 1, 1.5, 2, 3]),
    assembleStagger: value("assembleStagger", stagger),
    assembleAfter: index("assembleAfter", 101),
    assembleDelay: pick("assembleDelay", [0, 0, 0, 40, 80, 120, 200, 350, 500]),
    scramble: index("scramble", 6) !== 0,
    scrambleSpeed: value("scrambleSpeed", rates),
    duration: value("duration", durations),
    hold: value("hold", holds),
    speed: value("speed", [.75, 1, 1.25, 1.5]),
    gravity: value("gravity", [.5, .75, 1, 1.25, 1.5, 1.75]),
    tokens: value("tokens", [1000, 1317, 2000, 3000, budget], 1000 + index("tokens", budget - 999)),
    ramps,
  } satisfies Values & { seed: number; segmentCount: number; ramps: Ramps };
}
