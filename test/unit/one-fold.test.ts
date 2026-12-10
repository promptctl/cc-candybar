// [LAW:behavior-not-structure] What a value reads is folded once, and a read
// lands on one declaration, because no declared name sits under another. The
// theorem is asserted on the names the store is declared from — the built
// config, synthesis included — and on configs that try to break it, which the
// load refuses naming both names.

import { DEFAULT_DSL_CONFIG } from "../../src/config/default-dsl-config";
import { unauthored } from "../../src/config/dsl-loader";
import { declaredVariables } from "../../src/config/loader/refs";
import { menuStateKey } from "../../src/config/menu-keys";
import { ConfigError } from "../../src/config/loader/diagnostics";
import type { DslConfig } from "../../src/config/dsl-types";
import { listResolvablePaletteNames } from "../../src/themes/policy";
import {
  parseAndValidate,
  validateConfig,
} from "../../scripts/lib/draw-fixtures/parse-and-validate";

const ALLOWED = new Set(listResolvablePaletteNames());

// Every pair of declared names one of which starts the other.
function nested(config: DslConfig): string[] {
  const names = new Set([...declaredVariables(config)].map(([n]) => n));
  return [...names].flatMap((name) => {
    const parts = name.split(".");
    return parts
      .slice(1)
      .map((_, i) => parts.slice(0, i + 1).join("."))
      .filter((outer) => names.has(outer))
      .map((outer) => `${outer} < ${name}`);
  });
}

const overDefault = (src: string): DslConfig =>
  parseAndValidate("<user>", src, ALLOWED, DEFAULT_DSL_CONFIG);

const MENU = `{{ menu "applyTheme" "theme ▸" "theme ▾" }}`;

// The key of the menu a bare placement of `segment` hosts in the default
// preset's tree.
const applyThemeOf = (segment: string): string =>
  menuStateKey(
    { preset: "default", id: segment, segment },
    "applyTheme",
    undefined,
  );

describe("no declared name sits under another", () => {
  test("in the built bundled config, settings menu and edit chrome included", () => {
    const built = validateConfig(unauthored(DEFAULT_DSL_CONFIG));
    expect([...declaredVariables(built)].length).toBeGreaterThan(600);
    expect(nested(built)).toEqual([]);
  });

  test("in a built user config that places a menu and declares a group", () => {
    const built = overDefault(`{
      actions: { applyTheme: { set: "theme", from: "themes" } },
      segments: {
        themeMenu: { template: '${MENU}' },
        body: { template: "body" },
      },
      root: { v: [
        { h: ["themeMenu"] },
        { kind: "group", name: "details", label: "details", children: [{ kind: "segment", name: "body" }] },
      ] },
    }`);
    expect(Object.keys(built.variables)).toContain(applyThemeOf("themeMenu"));
    expect(Object.keys(built.variables)).toContain("groups.details");
    expect(nested(built)).toEqual([]);
  });

  // Menu and accordion keys are spelled prefix-free, so a shared key and a
  // placement's own menus never nest, whatever the names.
  test("an accordion key spelled like a placement id loads beside that placement's own menu", () => {
    const config = overDefault(`{
        actions: {
          applyTheme: { set: "theme", from: "themes" },
          applyStyle: { set: "style", from: "styles" },
        },
        segments: {
          themeMenu: { template: '${MENU}' },
          other: { template: '{{ menu "applyStyle" "style" (dict "key" "themeMenu") }}' },
        },
        root: { h: ["themeMenu", "other"] },
      }`);
    expect(config.variables[applyThemeOf("themeMenu")]).toBeDefined();
    expect(config.variables["menus._themeMenu"]).toBeDefined();
  });

  test("a user segment named like a settings accordion key, holding a menu, loads", () => {
    const config = overDefault(`{
        actions: { applyTheme: { set: "theme", from: "themes" } },
        segments: { candybar_gearPickers: { template: '${MENU}' } },
        root: { h: ["candybar_gearPickers"] },
      }`);
    expect(
      config.variables[applyThemeOf("candybar_gearPickers")],
    ).toBeDefined();
  });

  test("a user variable `menus` beside a placed menu is refused", () => {
    expect(() =>
      overDefault(`{
        variables: { menus: { kind: "literal", value: "x" } },
        actions: { applyTheme: { set: "theme", from: "themes" } },
        segments: { themeMenu: { template: '${MENU}' } },
        root: { h: ["themeMenu"] },
      }`),
    ).toThrow(
      `"${applyThemeOf("themeMenu")}" is declared under the variable "menus"`,
    );
  });

  test("a user variable above a name the settings menu declares is refused at the user's own name", () => {
    let thrown: unknown;
    try {
      overDefault(
        `{ variables: { theme: { kind: "state", key: "my-theme", default: "nord" } } }`,
      );
    } catch (e) {
      thrown = e;
    }
    expect(thrown).toBeInstanceOf(ConfigError);
    expect((thrown as ConfigError).issues).toEqual([
      expect.objectContaining({
        path: "variables.theme",
        message: expect.stringMatching(
          /"theme\.effective" is declared under the variable "theme" .* "theme\.effective" is declared outside this file .*, so rename "theme"\.$/,
        ),
      }),
      expect.objectContaining({
        path: "variables.theme",
        message: expect.stringContaining(
          '"theme.shown" is declared under the variable "theme"',
        ),
      }),
    ]);
  });

  test("a user's own nested names are refused, naming both", () => {
    expect(() =>
      overDefault(`{
        variables: {
          status: { kind: "literal", value: "x" },
          "status.home": { kind: "literal", value: "y" },
        },
      }`),
    ).toThrow(
      /"status\.home" is declared under the variable "status" .* Rename one so neither name starts with the other\./,
    );
    expect(() =>
      overDefault(`{
        segments: { s: { template: "s", vars: {
          a: { kind: "literal", value: "x" },
          "a.b": { kind: "literal", value: "y" },
        } } },
      }`),
    ).toThrow(/"s\.a\.b" is declared under the variable "s\.a"/);
  });

  test("a name under the page cursors' namespace is refused by its reservation", () => {
    expect(() =>
      overDefault(
        `{ variables: { "menupages.x": { kind: "literal", value: "x" } } }`,
      ),
    ).toThrow(/"menupages\.x" is in the reserved "menupages\." namespace/);
  });
});
