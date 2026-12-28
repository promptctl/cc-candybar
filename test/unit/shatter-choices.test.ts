import { entryEffects, entryPicker, entrySettings, exitEffects, exitPicker, exitSettings, parseEntryChoice, parseShatterEffect,
  rollEntry, rollExit } from "../../site/ui/shatter/effects";

const seed = 813;
const segments = Array.from({ length: 24 }, (_, index) => index);

test("Auto chooses one enabled entrance per pass and its die chooses another", () => {
  const settings = entrySettings({ entryPool: ["scramble", "teleport"] });
  const next = rollEntry("auto", settings, seed);
  expect(next.assembleEffect).toBe("auto");
  const passes = Array.from({ length: 8 }, (_, pass) => {
    const current = segments.map(entryPicker("auto", seed, pass, settings.entryPool));
    const rerolled = segments.map(entryPicker(next.assembleEffect, seed, pass, settings.entryPool, next.entryRoll));
    expect(new Set(current).size).toBe(1);
    expect(new Set(rerolled).size).toBe(1);
    expect(new Set([...current, ...rerolled])).toEqual(new Set(settings.entryPool));
    return current[0];
  });
  expect(new Set(passes)).toEqual(new Set(settings.entryPool));
});

test("mixed entrances include Scramble and stay on their segments when played in reverse order", () => {
  const settings = entrySettings({ entryPool: ["scramble", "scan"], entryRoll: 3 });
  const pick = entryPicker("random", seed, 2, settings.entryPool, settings.entryRoll);
  const mixed = segments.map(pick);
  expect(new Set(mixed)).toEqual(new Set(settings.entryPool));
  const next = rollEntry("random", settings, seed);
  expect(next.assembleEffect).toBe("random");
  expect(segments.map(entryPicker(next.assembleEffect, seed, 2, settings.entryPool, next.entryRoll))).not.toEqual(mixed);
  const restored = entrySettings(JSON.parse(JSON.stringify(settings)));
  const replay = entryPicker("random", seed, 2, restored.entryPool, restored.entryRoll);
  expect([...segments].reverse().map(replay).reverse()).toEqual(mixed);
});

test("exits and entrances draw independently with the same pool and seed", () => {
  const pool = ["burn", "teleport", "smoke", "scan", "scramble"] as const;
  const exits = exitSettings({ exitPool: pool });
  const entries = entrySettings({ entryPool: pool });
  const outgoing = segments.map(exitPicker("random", seed, 0, exits.exitPool));
  const incoming = segments.map(entryPicker("random", seed, 0, entries.entryPool));
  expect(new Set(outgoing)).toEqual(new Set(pool));
  expect(new Set(incoming)).toEqual(new Set(pool));
  // [LAW:behavior-not-structure] Catalog order differs between phases.
  // Compare the draws as positions in their own pools.
  expect(outgoing.map((e) => exits.exitPool.indexOf(e))).not.toEqual(incoming.map((e) => entries.entryPool.indexOf(e)));
  const saved = { ...entries, ...exits, ...rollEntry("random", entries, seed) };
  expect(segments.map(exitPicker("random", seed, 0, saved.exitPool, saved.exitRoll))).toEqual(outgoing);
  expect(segments.map(entryPicker("random", seed, 0, saved.entryPool, saved.entryRoll))).not.toEqual(incoming);
  const rerolled = rollExit("random", exits, seed);
  expect(segments.map(exitPicker("random", seed, 0, exits.exitPool, rerolled.exitRoll))).not.toEqual(outgoing);
});

test("new exits are available individually and in mixes while an older preset keeps its original choices", () => {
  const saved = { exitPool: ["shatter", "burn", "teleport"], exitRoll: 2 } as const;
  const restored = exitSettings(JSON.parse(JSON.stringify(saved)));
  expect(restored).toEqual(saved);
  expect(new Set(segments.map(exitPicker("random", seed, 0, restored.exitPool, restored.exitRoll))))
    .toEqual(new Set(saved.exitPool));
  for (const effect of ["smoke", "scan", "scramble"]) {
    expect(parseShatterEffect(effect)).toBe(effect);
    expect(exitSettings().exitPool).toContain(effect);
  }
});

test("new pools include Burn in while saved pools keep the original mix", () => {
  const saved = { entryPool: ["assemble", "smoke", "teleport", "scan", "scramble"], entryRoll: 3 } as const;
  const restored = entrySettings(JSON.parse(JSON.stringify(saved)));
  expect(entrySettings().entryPool).toContain("burn");
  expect(parseEntryChoice("burn")).toBe("burn");
  expect(restored).toEqual(saved);
  expect(segments.map(entryPicker("random", seed, 2, restored.entryPool, restored.entryRoll))).not.toContain("burn");
});

test("fixed effects ignore automatic filters and roll to another fixed effect of the same phase", () => {
  const settings = entrySettings({ entryPool: ["teleport"] });
  expect(new Set(segments.map(entryPicker("scramble", seed, 0, settings.entryPool)))).toEqual(new Set(["scramble"]));
  const next = rollEntry("scramble", settings, seed);
  expect(Object.keys(entryEffects)).toContain(next.assembleEffect);
  expect(next.assembleEffect).not.toBe("scramble");
  const exit = rollExit("shatter", exitSettings(), seed);
  expect(Object.keys(exitEffects)).toContain(exit.shatterEffect);
  expect(exit.shatterEffect).not.toBe("shatter");
});

test("invalid effect selections fail before playback", () => {
  expect(() => parseEntryChoice("shatter")).toThrow(/entrance/);
  expect(() => parseShatterEffect("assemble")).toThrow(/exit/);
  expect(() => entrySettings({ entryPool: [] })).toThrow(/at least one/);
  expect(() => entrySettings({ entryPool: ["scramble", "scramble"] })).toThrow(/repeated/);
  expect(() => exitSettings({ exitPool: ["assemble"] })).toThrow(/exit/);
  expect(() => entrySettings({ entryRoll: -.5 })).toThrow(/roll/);
});
