// [LAW:behavior-not-structure] A session's pick reads through its setting's
// one parse into unset, held or stale, and folds under the one precedence; a
// stale pick that decided gets one message naming the setting, the spelling,
// what it falls back to and what the setting can hold, and one repair: a reset
// to what lies beneath it, or, for a theme, another pick.

import { DEFAULT_DSL_CONFIG } from "../../src/config/default-dsl-config";
import { placementDraftKey } from "../../src/config/edit-chrome";
import { resolveEffectiveGlobals } from "../../src/config/effective-globals";
import { settingTable, placementFold } from "../../src/config/setting-table";
import { settingOpening } from "../../src/config/settings-menu";
import { stalePicks } from "../../src/config/stale-picks";
import { sessionIdOf } from "../../src/daemon/foundations/session-id";
import { hrefOfDrawnLink } from "../../src/render/drawn-link";
import { staleOffer } from "../../src/renderer/stale-repair";
import {
  BOOLEAN_MEMBERS,
  foldSetting,
  heldBy,
  listResolvablePaletteNames,
  placementThemeNames,
} from "../../src/themes/policy";
import {
  parseSettingSpelling,
  settingSpelling,
  type DslConfig,
} from "../../src/config/dsl-types";
import { parseAndValidate } from "../../scripts/lib/draw-fixtures/parse-and-validate";

const ALLOWED = new Set(listResolvablePaletteNames());

const CONFIG = parseAndValidate(
  "<user>",
  `{
    styles: { vapor: { hueShift: 90 } },
    presets: { roomy: { globals: { padding: 3 } } },
    segments: {
      probe: {
        template: "{{ .settings.size }}",
        settings: { size: { label: "Size", domain: { min: 0, max: 5 }, default: 1 } },
      },
    },
    root: { h: [{ seg: "probe", id: "probe", settings: { size: 3 } }] },
  }`,
  ALLOWED,
  DEFAULT_DSL_CONFIG,
);
const TABLE = settingTable(CONFIG);
const SIZE = placementDraftKey(
  { preset: "default", id: "probe", segment: "probe" },
  "size",
);

const sizeRow = () => {
  const row = TABLE.placementsOf("default").find((p) => p.key === SIZE);
  if (row === undefined) throw new Error(`no row for ${SIZE}`);
  return row;
};

describe("a pick read through its setting's parse", () => {
  test("is unset, held, or stale with the spelling it holds", () => {
    const parse = (raw: string) => (raw === "ok" ? raw : null);
    expect(heldBy(null, parse)).toEqual({ kind: "unset" });
    expect(heldBy("ok", parse)).toEqual({ kind: "held", value: "ok" });
    expect(heldBy("gone", parse)).toEqual({ kind: "stale", raw: "gone" });
  });

  // The picker offers the domain's members and the row's parse admits what the
  // fold may hold: the two must agree, or a menu offers a value the next frame
  // warns it cannot hold.
  test("a placement's theme row admits every member its domain offers", () => {
    const decl = { label: "theme", domain: "theme", default: "bar" } as const;
    for (const name of placementThemeNames()) {
      expect(parseSettingSpelling(decl, name)).toBe(name);
    }
    expect(parseSettingSpelling(decl, "no-such-theme")).toBeNull();
  });

  test("a boolean setting spells its members as the session store does", () => {
    const decl = { label: "wrap", domain: "bool", default: true } as const;
    for (const member of BOOLEAN_MEMBERS) {
      expect(String(parseSettingSpelling(decl, member))).toBe(member);
    }
    expect(parseSettingSpelling(decl, "yes")).toBeNull();
  });

  test("each setting's row admits its domain and nothing else", () => {
    const { theme, style, preset, padding, effect } = TABLE.globals;
    const [installed] = listResolvablePaletteNames();
    expect(theme.parse(installed!)).toBe(installed);
    expect(theme.parse("no-such-theme")).toBeNull();
    expect(style.parse("vapor")).not.toBeNull();
    expect(style.parse("other")).toBeNull();
    // Object.prototype's keys are no declared style.
    expect(style.parse("constructor")).toBeNull();
    // The floor preset is a member, though no config declares it.
    expect(preset.parse("default")).toBe("default");
    expect(preset.parse("roomy")).toBe("roomy");
    expect(preset.parse("gone")).toBeNull();
    expect(padding.parse("16")).toBe(16);
    expect(padding.parse("99")).toBeNull();
    expect(effect.parse("glitter")).toBeNull();
    expect(sizeRow().parse("5")).toBe(5);
    expect(sizeRow().parse("9")).toBeNull();
  });

  test("every row is keyed by its session key", () => {
    for (const [key, row] of TABLE.rows) expect(row.key).toBe(key);
    expect(TABLE.rows.get(SIZE)).toBe(sizeRow());
  });
});

describe("the fold", () => {
  test("a staged value outranks a pick, stale or held", () => {
    expect(foldSetting(7, { kind: "stale", raw: "x" }, 1)).toEqual({
      value: 7,
      decidedBy: { kind: "staged" },
    });
    expect(foldSetting(7, { kind: "held", value: 4 }, 1).value).toBe(7);
  });

  test("a held pick decides; a stale one yields what lies beneath it and says so", () => {
    expect(foldSetting(undefined, { kind: "held", value: 4 }, 1)).toEqual({
      value: 4,
      decidedBy: { kind: "picked" },
    });
    expect(foldSetting(undefined, { kind: "stale", raw: "x" }, 1)).toEqual({
      value: 1,
      decidedBy: { kind: "stale", raw: "x" },
    });
    expect(foldSetting(undefined, { kind: "unset" }, 1)).toEqual({
      value: 1,
      decidedBy: { kind: "beneath" },
    });
  });

  test("a placement's stale pick folds to the placement's own value", () => {
    expect(placementFold(sizeRow(), "9")).toEqual({
      value: 3,
      decidedBy: { kind: "stale", raw: "9" },
    });
    expect(placementFold(sizeRow(), "4").value).toBe(4);
  });
});

// A config whose style is a rule's to name.
const RULED = parseAndValidate(
  "<user>",
  `{ globals: { style: '{{ if eq .session.id "x" }}muted{{ else }}none{{ end }}' } }`,
  ALLOWED,
  DEFAULT_DSL_CONFIG,
);

// The stale picks of a session holding `picks`, as its draw reads them: from
// the picks and the globals they resolve to.
function staleOf(picks: Record<string, string>, config: DslConfig = CONFIG) {
  const held = new Map(Object.entries(picks));
  const pick = (key: string) => held.get(key) ?? null;
  return stalePicks(
    config,
    resolveEffectiveGlobals(config, pick, () => false),
    pick,
  );
}

describe("a session's stale picks", () => {
  test("a pick its setting holds, or none, is no stale pick", () => {
    expect(staleOf({})).toEqual([]);
    expect(staleOf({ padding: "4", style: "vapor" })).toEqual([]);
  });

  test("names the setting, the spelling, what it falls back to and what it can hold, and resets to what lies beneath", () => {
    const beneath = settingSpelling(
      resolveEffectiveGlobals(
        CONFIG,
        () => null,
        () => false,
      ).padding,
    );
    expect(staleOf({ padding: "99" })).toEqual([
      {
        row: TABLE.globals.padding,
        held: "99",
        message:
          `Setting padding holds "99", which it cannot hold, so it falls back to "${beneath}". ` +
          "It can hold an integer from 0 to 16.",
        repair: { kind: "release", label: `Reset to ${beneath}` },
      },
    ]);
  });

  // A rule's answer is the draw's to settle, so neither the message nor the
  // reset states one.
  test("a pick over a rule in the config resets to the rule", () => {
    const [stale, ...others] = staleOf({ style: "vapor" }, RULED);
    expect(others).toEqual([]);
    expect(stale!.message).toContain(
      `holds "vapor", which it cannot hold, so it falls back to the config's rule. It can hold one of "none"`,
    );
    expect(stale!.repair).toEqual({
      kind: "release",
      label: "Reset to the config's rule",
    });
  });

  test("a stale theme says what the setting can hold, opens its control, and never asks for a save", () => {
    const [retired] = staleOf({ theme: "dark" });
    expect(retired!.message).toContain(
      '"dark" was retired; write "textual-dark"',
    );
    expect(retired!.message).not.toMatch(/\bsave\b/i);
    expect(retired!.repair).toEqual({
      kind: "pick-another",
      label: "Pick another",
      opens: settingOpening("theme"),
    });
    const [uninstalled] = staleOf({ theme: "no-such-theme" });
    expect(uninstalled!.message).toMatch(
      /It can hold one of \d+ values, such as /,
    );
    expect(uninstalled!.repair.kind).toBe("pick-another");
  });

  test("a placement's stale pick decides only in the preset the session is on", () => {
    expect(staleOf({ [SIZE]: "9" })).toEqual([
      {
        row: sizeRow(),
        held: "9",
        message:
          'Setting "size" of placement "probe" holds "9", which it cannot hold, so it falls back to "3". ' +
          "It can hold an integer from 0 to 5.",
        repair: { kind: "release", label: "Reset to 3" },
      },
    ]);
    expect(staleOf({ preset: "roomy", [SIZE]: "9" })).toEqual([]);
  });

  // Whether the bar shows a setting's cell is a frame's fact, and the pick
  // decides the setting the moment its placement shows.
  test("a placement its `when` hides is listed", () => {
    const hidden = parseAndValidate(
      "<user>",
      `{
        segments: {
          probe: {
            template: "{{ .settings.size }}",
            settings: { size: { label: "Size", domain: { min: 0, max: 5 }, default: 1 } },
          },
        },
        root: { h: [{ seg: "probe", id: "probe", when: "{{ false }}", settings: { size: 3 } }] },
      }`,
      ALLOWED,
      DEFAULT_DSL_CONFIG,
    );
    expect(
      staleOf({ [SIZE]: "9" }, hidden).map(({ row, held }) => [row.key, held]),
    ).toEqual([[SIZE, "9"]]);
  });
});

describe("the repair as the viewer draws it", () => {
  const SID = sessionIdOf("stale-repair");
  const drawn = (picks: Record<string, string>, config?: DslConfig) =>
    staleOf(picks, config).map((stale) => staleOffer(SID, stale).repair);

  test("a reset names what lies beneath the pick", () => {
    expect(drawn({ [SIZE]: "9" }).map(({ text }) => text)).toEqual([
      "[Reset to 3]",
    ]);
    expect(drawn({ style: "gone" }, RULED).map(({ text }) => text)).toEqual([
      "[Reset to the config's rule]",
    ]);
  });

  test("a theme's is another pick, and its click says which setting's", () => {
    const [repair, ...others] = drawn({ theme: "no-such-theme" });
    expect(others).toEqual([]);
    expect(repair!.text).toBe("[Pick another]");
    expect(hrefOfDrawnLink(repair!.link!)).toContain(
      "does=pick+another+theme&",
    );
  });
});

describe("one owner per session key", () => {
  const load = (variables: string) => () =>
    parseAndValidate(
      "<user>",
      `{
        variables: ${variables},
        segments: {
          probe: {
            template: "{{ .settings.size }}",
            settings: { size: { label: "Size", domain: { min: 0, max: 5 }, default: 1 } },
          },
        },
        root: { h: [{ seg: "probe", id: "probe" }] },
      }`,
      ALLOWED,
      DEFAULT_DSL_CONFIG,
    );

  test("a state variable over a globals setting's key is refused", () => {
    expect(load(`{ mine: { kind: "state", key: "theme" } }`)).toThrow(
      /variables\.mine: a state variable reads "theme", which is the session key of setting theme — the setting owns it; read its value from the "theme\.effective" variable/,
    );
  });

  test("one over a placement setting's key is refused as edit mode's own", () => {
    expect(load(`{ mine: { kind: "state", key: "${SIZE}" } }`)).toThrow(
      /is in the "edit\." namespace, where the bar mints its own keys/,
    );
  });

  test("a plain state key is the variable's own", () => {
    expect(load(`{ mine: { kind: "state", key: "mood" } }`)).not.toThrow();
  });
});
