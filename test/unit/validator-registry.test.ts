// [LAW:single-enforcer] A gate is derived from ONE config: whether two
// contributions may share a key is decided by mergeKeySpecs among that config's
// own actions (and the daemon-wide keys), never across the configs the daemon
// happens to hold at once (brandon-state-gates-lbs). Driven through the generic
// keyspace with a config that is nothing but its contributions, so each case
// states exactly what a config declares.

import {
  createKeyspace,
  type KeySpecContribution,
} from "../../src/daemon/foundations/validator-registry";

interface Declares {
  readonly contributions: readonly KeySpecContribution[];
}

const declares = (...contributions: KeySpecContribution[]): Declares => ({
  contributions,
});

const keyspace = (
  baseline: Parameters<typeof createKeyspace>[0] = {},
  noun = "config",
) => createKeyspace<Declares>(baseline, noun, (c) => c.contributions);

describe("two configs declaring one key", () => {
  test("different ranges: each config's sessions are gated and bounded by their own", () => {
    const ks = keyspace();
    const narrow = declares({
      key: "width",
      spec: { kind: "range", min: 1, max: 3 },
    });
    const wide = declares({
      key: "width",
      spec: { kind: "range", min: 1, max: 9 },
    });
    // Both gates built, in either order: neither widens the other.
    const wideGate = ks.gateFor(wide);
    const narrowGate = ks.gateFor(narrow);
    expect(narrowGate.rangeParamsFor("width")).toEqual({ min: 1, max: 3 });
    expect(wideGate.rangeParamsFor("width")).toEqual({ min: 1, max: 9 });
    expect(narrowGate.validate("width", "7")).toEqual({ ok: true, value: "3" });
    expect(wideGate.validate("width", "7")).toEqual({ ok: true, value: "7" });
  });

  test("a word list in one and a range in the other: both gate, neither throws", () => {
    const ks = keyspace();
    const words = declares({
      key: "width",
      spec: { kind: "allow-list", allowed: ["narrow", "wide"] },
    });
    const range = declares({
      key: "width",
      spec: { kind: "range", min: 1, max: 9 },
    });
    const wordGate = ks.gateFor(words);
    const rangeGate = ks.gateFor(range);
    expect(wordGate.validate("width", "wide")).toEqual({
      ok: true,
      value: "wide",
    });
    expect(wordGate.validate("width", "4").ok).toBe(false);
    expect(wordGate.rangeParamsFor("width")).toBeNull();
    expect(rangeGate.validate("width", "4")).toEqual({ ok: true, value: "4" });
    expect(rangeGate.validate("width", "wide").ok).toBe(false);
  });

  test("a key only one config declares is unknown to the other's sessions", () => {
    const ks = keyspace();
    const has = declares({
      key: "mode",
      spec: { kind: "allow-list", allowed: ["full"] },
    });
    expect(ks.gateFor(has).listKeys()).toEqual(["mode"]);
    const other = ks.gateFor(declares());
    expect(other.listKeys()).toEqual([]);
    const refused = other.validate("mode", "full");
    expect(refused.ok).toBe(false);
    if (!refused.ok)
      expect(refused.reason).toMatch(/unknown config key "mode"/);
  });
});

describe("one config's own contributions", () => {
  test("one parser gates repeated declarations and every compatible list member", () => {
    const parse = (raw: string) => (raw.toLowerCase() === "red" ? "red" : null);
    const parsed = {
      kind: "domain",
      domain: { parse, description: "red" },
    } as const;
    const gate = keyspace().gateFor(
      declares(
        { key: "color", spec: parsed },
        { key: "color", spec: { kind: "allow-list", allowed: ["RED"] } },
        { key: "color", spec: parsed },
      ),
    );
    expect(gate.validate("color", "Red")).toEqual({ ok: true, value: "red" });
    expect(gate.validate("color", "blue").ok).toBe(false);
    expect(() =>
      keyspace().gateFor(
        declares(
          { key: "color", spec: parsed },
          {
            key: "color",
            spec: { kind: "allow-list", allowed: ["RED", "blue"] },
          },
        ),
      ),
    ).toThrow(/"blue" outside its domain/);
  });

  test("different parsers and integer declarations cannot share a parsed key in either order", () => {
    const parsed = {
      kind: "domain",
      domain: { parse: (raw: string) => raw, description: "a word" },
    } as const;
    const others: KeySpecContribution["spec"][] = [
      {
        kind: "domain",
        domain: {
          parse: (raw) => raw.toLowerCase(),
          description: "a lowercase word",
        },
      },
      { kind: "int" },
      { kind: "range", min: 0, max: 1 },
    ];
    for (const other of others) {
      for (const pair of [
        [parsed, other],
        [other, parsed],
      ]) {
        expect(() =>
          keyspace().gateFor(
            declares(...pair.map((spec) => ({ key: "color", spec }))),
          ),
        ).toThrow(/key "color".*incompatible value domains/);
      }
    }
  });

  test("an empty allow-list and a range coexist, gated by the range", () => {
    // Every config's settings menu makes `padding` a clearable key (an empty
    // allow-list) while a user's own `persist` stepper makes it a range.
    const gate = keyspace().gateFor(
      declares(
        { key: "padding", spec: { kind: "allow-list", allowed: [] } },
        { key: "padding", spec: { kind: "range", min: 0, max: 16 } },
      ),
    );
    expect(gate.rangeParamsFor("padding")).toEqual({ min: 0, max: 16 });
    expect(gate.validate("padding", "4")).toMatchObject({ ok: true });
    expect(gate.validate("padding", "40")).toEqual({ ok: true, value: "16" });
    expect(gate.validate("padding", "wide").ok).toBe(false);
  });

  test("an incoherent pair is refused when the gate is built", () => {
    const ks = keyspace();
    expect(() =>
      ks.gateFor(
        declares(
          { key: "padding", spec: { kind: "range", min: 0, max: 16 } },
          { key: "padding", spec: { kind: "allow-list", allowed: ["wide"] } },
        ),
      ),
    ).toThrow(/non-integer/);
  });

  test("a built-in key re-claimed, an empty key and a slash-bearing key are refused", () => {
    const ks = keyspace(
      { theme: (raw) => ({ ok: true, value: raw }) },
      "state",
    );
    expect(() =>
      ks.gateFor(declares({ key: "theme", spec: { kind: "int" } })),
    ).toThrow(/"theme" is a built-in state key/);
    expect(() =>
      ks.gateFor(declares({ key: "", spec: { kind: "int" } })),
    ).toThrow(/key is required/);
    expect(() =>
      ks.gateFor(declares({ key: "a/b", spec: { kind: "int" } })),
    ).toThrow(/slash-free/);
  });

  test("a config's gate is derived once, and again for the object a reload makes", () => {
    let derived = 0;
    const ks = createKeyspace<Declares>({}, "config", (c) => {
      derived++;
      return c.contributions;
    });
    const config = declares({ key: "mode", spec: { kind: "int" } });
    expect(ks.gateFor(config)).toBe(ks.gateFor(config));
    expect(derived).toBe(1);
    ks.gateFor(declares(...config.contributions));
    expect(derived).toBe(2);
  });
});
