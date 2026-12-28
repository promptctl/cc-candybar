import { seedByCodePoint, seedIndex } from "../../../src/utils/seed";
import { exitDurations, entryDurations, type ShatterEffect, type AssembleEffect } from "../../../src/render/shatter/matter";
export type { ShatterEffect, AssembleEffect };
export type { Lettering } from "../../../src/render/shatter/lettering";

export const exitEffects = {
  shatter: { label: "Shatter", hint: "Break each segment into hot fragments that scatter and cool." },
  burn: { label: "Burn away", hint: "Fire spreads from a burning neighbor across the shared edge. Isolated fires start at seeded points.", ...exitDurations.burn },
  teleport: { label: "Teleport", hint: "Flash white, collapse to a narrow beam, then shoot upward.", ...exitDurations.teleport },
  smoke: { label: "Dissipate", hint: "Let the segment drift apart in a rising cloud of cool smoke.", ...exitDurations.smoke },
  scan: { label: "Scan out", hint: "Erase the segment in pixels behind a moving band of light.", ...exitDurations.scan },
  scramble: { label: "Scramble", hint: "Break the lettering into shifting characters, then dissolve the segment." },
} as const satisfies Record<ShatterEffect, { label: string; hint: string }>;

export const entryEffects = {
  assemble: { label: "Gather pieces", hint: "Draw the scattered pieces into place to form each segment." },
  smoke: { label: "Condense", hint: "Draw wisps of smoke inward until the lettering takes shape.", ...entryDurations.smoke },
  teleport: { label: "Beam in", hint: "Drop a beam of light from above and unfold it into a segment.", ...entryDurations.teleport },
  scan: { label: "Scan in", hint: "Sweep a bright edge across each segment, revealing the text in pixels.", ...entryDurations.scan },
  scramble: { label: "Scramble", hint: "The segment appears with shifting letters that settle into place." },
  burn: { label: "Burn in", hint: "A line of flame reveals the new segment, leaving the letters behind as the embers rise.", ...entryDurations.burn },
} as const satisfies Record<AssembleEffect, { label: string; hint: string }>;

const automatic = {
  auto: { label: "Auto per pass" },
  random: { label: "Mix segments" },
} as const;

export type Effect = ShatterEffect | AssembleEffect;
export type Choice<E extends Effect> = E | keyof typeof automatic;
type Pool<E extends Effect> = readonly [E, ...E[]];

export function isRandomEffect(choice: Choice<Effect>): choice is keyof typeof automatic {
  return choice === "auto" || choice === "random";
}

// [LAW:one-type-per-behavior] Both selectors share a draw policy. Each
// catalog supplies its own legal effects and independent sequence of draws.
function catalog<E extends Effect>(phase: "exit" | "entry", effects: Record<E, { label: string; hint: string }>) {
  const name = phase === "exit" ? "exit" : "entrance";
  const all: Pool<E> = Object.keys(effects) as [E, ...E[]];
  // Pair the menus visually. Keep the original pool order for seeded
  // draws so an existing saved mix still assigns the same segments.
  const order = Object.keys(exitEffects);
  const position = (effect: E) => order.indexOf(effect === "assemble" ? "shatter" : effect);
  const menu = [...all].sort((a, b) => position(a) - position(b));
  const sorted = Object.fromEntries(menu.map((key) => [key, effects[key]])) as typeof effects;
  const choices = { ...sorted, ...automatic };
  function parse(value: unknown) {
    if (typeof value !== "string" || !Object.hasOwn(choices, value)) throw Error("Unknown " + name + " effect.");
    return value as Choice<E>;
  }
  function settings(pool: unknown = all, roll: unknown = 0) {
    if (!Array.isArray(pool) || !pool.length) throw Error("Choose at least one " + name + " effect.");
    const [first, ...rest] = all.filter((effect) => pool.includes(effect));
    if (!first || rest.length + 1 !== pool.length) throw Error("Unknown or repeated " + name + " effect.");
    if (typeof roll !== "number" || !Number.isSafeInteger(roll) || roll < 0) throw Error("Invalid " + name + " roll.");
    return { pool: [first, ...rest] as const, roll };
  }
  function reroll(choice: Choice<E>, pool: Pool<E>, roll: number, seed: number) {
    const key = seedByCodePoint(seed, phase + "/roll/" + roll);
    if (!isRandomEffect(choice)) {
      const others = all.filter((effect) => effect !== choice);
      return { choice: others[seedIndex(key, others.length)]!, roll: roll + 1 };
    }
    // Rotate by a nonzero offset so rolling Auto always gives a new pick.
    const offset = choice === "auto" && pool.length > 1 ? seedIndex(key, pool.length - 1) : 0;
    return { choice, roll: roll + 1 + offset };
  }
  // [LAW:no-ambient-temporal-coupling] Picking by fitted segment index
  // keeps effects on the same segments through order and stagger edits.
  function picker(choice: Choice<E>, seed: number, pass = 0, pool = all, roll = 0): (index: number) => E {
    if (!isRandomEffect(choice)) return () => choice;
    const key = seedByCodePoint(seed, phase + "/effect/" + pass);
    if (choice === "auto") {
      const effect = pool[(seedIndex(key, pool.length) + roll) % pool.length]!;
      return () => effect;
    }
    return (index: number) => pool[seedIndex(seedByCodePoint(key, "/" + roll + "/" + index), pool.length)]!;
  }
  return { phase, effects, all, menu, choices, parse, settings, reroll, picker };
}

export type EffectCatalog<E extends Effect> = ReturnType<typeof catalog<E>>;
export const exits = catalog("exit", exitEffects);
export const entries = catalog("entry", entryEffects);
export const { choices: exitChoices, all: allExits, parse: parseShatterEffect, picker: exitPicker } = exits;
export const { choices: entryChoices, all: allEntries, parse: parseEntryChoice, picker: entryPicker } = entries;
export type ExitChoice = Choice<ShatterEffect>;
export type EntryChoice = Choice<AssembleEffect>;
export type ExitPool = Pool<ShatterEffect>;
export type EntryPool = Pool<AssembleEffect>;

export type ExitSettings = { exitPool: ExitPool; exitRoll: number };
export type EntrySettings = { entryPool: EntryPool; entryRoll: number };
// [LAW:single-enforcer] An Auto pass can change the drawn effects while
// its available controls and the settings needed to reproduce it stay put.
type Selection = Partial<ExitSettings & EntrySettings> & {
  exit?: ExitChoice; entry?: EntryChoice;
  scramble?: { overlay?: boolean }; exitScramble?: { overlay?: boolean };
};
function lettering(pool: readonly Effect[], enabled = false) {
  const standalone = pool.includes("scramble");
  const canOverlay = pool.some((effect) => effect !== "scramble");
  const overlay = canOverlay && enabled;
  return { standalone, canOverlay, overlay, active: standalone || overlay };
}
export function activeEffects({ exit = "shatter", entry = "assemble", exitPool = allExits, entryPool = allEntries,
  scramble, exitScramble }: Selection) {
  const outgoing = isRandomEffect(exit) ? exitPool : [exit];
  const incoming = isRandomEffect(entry) ? entryPool : [entry];
  const leaving = lettering(outgoing, exitScramble?.overlay);
  const arriving = lettering(incoming, scramble?.overlay);
  return {
    shatter: outgoing.includes("shatter"), gather: incoming.includes("assemble"),
    scramble: arriving.active, exitScramble: leaving.active, arriving, leaving,
  };
}

export function exitSettings({ exitPool, exitRoll }: { exitPool?: unknown; exitRoll?: unknown } = {}): ExitSettings {
  const { pool, roll } = exits.settings(exitPool, exitRoll);
  return { exitPool: pool, exitRoll: roll };
}
export function entrySettings({ entryPool, entryRoll }: { entryPool?: unknown; entryRoll?: unknown } = {}): EntrySettings {
  const { pool, roll } = entries.settings(entryPool, entryRoll);
  return { entryPool: pool, entryRoll: roll };
}
export function rollExit(choice: ExitChoice, { exitPool, exitRoll }: ExitSettings, seed: number) {
  const next = exits.reroll(choice, exitPool, exitRoll, seed);
  return { shatterEffect: next.choice, exitRoll: next.roll };
}
export function rollEntry(choice: EntryChoice, { entryPool, entryRoll }: EntrySettings, seed: number) {
  const next = entries.reroll(choice, entryPool, entryRoll, seed);
  return { assembleEffect: next.choice, entryRoll: next.roll };
}
