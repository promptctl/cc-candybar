import type { activeEffects, EntryChoice, EntrySettings, ExitChoice, ExitSettings } from "./effects";
import type { Order } from "./order";
import type { Quantity, Ramps } from "./ramps";

// [LAW:one-source-of-truth] A control's ID is its URL, ramp and lock key.
// The same mapping groups the live values for playback and unpacks presets.
export type Values = Record<Quantity | "assembleAfter" | "assembleDelay", number> & {
  shatterOrder: Order; assembleOrder: Order; oneAtATime: boolean; exitOneAtATime: boolean;
  shatterEffect: ExitChoice; assembleEffect: EntryChoice; scramble: boolean; exitScramble: boolean;
};
type Setting = keyof Values;
type Layout = { readonly [name: string]: Setting | Layout };
const layout = {
  exit: { order: "shatterOrder", startRate: "shatter", segmentSpeed: "shatterMotion", stagger: "shatterStagger",
    oneAtATime: "exitOneAtATime" },
  entry: { order: "assembleOrder", startRate: "assemble", segmentSpeed: "assembleMotion", stagger: "assembleStagger",
    oneAtATime: "oneAtATime", afterPercent: "assembleAfter", delayMs: "assembleDelay" },
  effects: {
    exit: "shatterEffect", entry: "assembleEffect",
    shatter: { pieces: "pieces", travel: "travel", energy: "energy" },
    gather: { pieces: "gatherPieces", travel: "gatherTravel", energy: "gatherEnergy" },
    exitScramble: { overlay: "exitScramble", rate: "exitScrambleSpeed", seconds: "exitDuration", hold: "exitHold" },
    scramble: { overlay: "scramble", rate: "scrambleSpeed", seconds: "duration", hold: "hold" },
  },
  scene: { playbackSpeed: "speed", gravityG: "gravity", tokens: "tokens" },
} as const satisfies Layout;

type Group<T> = T extends Setting ? Values[T] : { -readonly [K in keyof T]: Group<T[K]> };
type Groups = Group<typeof layout>;
export type Timing = Groups["exit"];
export type Selections = ExitSettings & EntrySettings;
export type Parameters = Omit<Groups, "effects"> & { effects: Groups["effects"] & Selections };

// Save every control for later editing, but show only the curves used by
// the selected effects in the reproducible playback example.
export function activeRamps(ramps: Ramps | undefined, active: ReturnType<typeof activeEffects>) {
  const result = { ...ramps };
  for (const effect of ["shatter", "gather", "scramble", "exitScramble"] as const) {
    if (!active[effect]) for (const key of Object.values(layout.effects[effect])) {
      if (key !== "scramble" && key !== "exitScramble") delete result[key];
    }
  }
  if (!active.leaving.standalone) delete result.exitHold;
  return result;
}

export function parameters(values: Values, selections: Selections): Parameters {
  function read(group: Layout): object {
    return Object.fromEntries(Object.entries(group).map(([name, key]) =>
      [name, typeof key === "string" ? values[key] : read(key)]));
  }
  const grouped = read(layout) as Groups;
  return { ...grouped, effects: { ...grouped.effects, ...selections } };
}

export function unpack(data: unknown) {
  const values = new Map<Setting, unknown>();
  function read(group: Layout, input: unknown) {
    // Older presets omit these entire groups. An incomplete group
    // still produces explicit missing values for the loader to reject.
    if (input === undefined && (group === layout.effects.gather || group === layout.effects.exitScramble)) return;
    if (!input || typeof input !== "object") throw Error("Missing group in Shatter preset.");
    for (const [name, key] of Object.entries(group)) {
      const value = (input as Record<string, unknown>)[name];
      if (key === "exitOneAtATime" && value === undefined) continue;
      if (typeof key === "string") values.set(key, value);
      else read(key, value);
    }
  }
  read(layout, data);
  return values;
}
