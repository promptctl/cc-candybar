import { IDENTITY } from "@promptctl/rich-js";
import {
  buildDisclosureNest,
  closeNested,
  openRoots,
} from "../../src/config/disclosure-nest";
import { disclosureNode } from "../../src/config/disclosure";
import { menuPageKey, sharedMenuStateKey } from "../../src/config/menu-keys";
import type { DisclosureRef, DslConfig } from "../../src/config/dsl-types";

const ref = (key: string, member: string): DisclosureRef => ({
  variable: key,
  key,
  member,
});

const parent = ref("parent", "open");
const child = ref("child", "open");
const emptyConfig: DslConfig = {
  globals: {},
  variables: {},
  segments: {},
  root: { rows: {} },
  actions: {},
  styles: { none: IDENTITY },
  presets: {},
  helpers: {},
  themeDefaults: {},
  placements: {},
};

const config: DslConfig = {
  ...emptyConfig,
  root: {
    rows: {
      main: disclosureNode(
        "parentTrigger",
        parent,
        {
          kind: "container",
          direction: "horizontal",
          children: [
            disclosureNode(
              "childTrigger",
              child,
              {
                kind: "container",
                direction: "horizontal",
                children: [],
              },
              "drop",
            ),
          ],
        },
        "drop",
      ),
    },
  },
  variables: {
    parent: { kind: "state", key: "parent" },
    child: { kind: "state", key: "child", within: [parent] },
    flag: { kind: "state", key: "flag", default: "false", within: [child] },
  },
  actions: {
    parent: { set: "parent", cycle: ["closed", "open"] },
    child: { set: "child", cycle: ["closed", "open"] },
    flag: { set: "flag", cycle: ["false", "true"] },
  },
};

describe("disclosure nesting", () => {
  const nest = buildDisclosureNest(config);
  const read = (values: Record<string, string>) => (key: string) =>
    values[key] ?? null;

  test("the destination tracks the open accordion member and its page, independent of storage and other values", () => {
    const key = sharedMenuStateKey("underParent");
    const page = menuPageKey(key);
    const vars = {
      ...config.variables,
      [key]: { kind: "state" as const, key, within: [parent] },
    };
    const actions = {
      ...config.actions,
      colors: { set: key, cycle: ["closed", "colors"] },
      fonts: { set: key, cycle: ["closed", "fonts"] },
    };
    const menu = buildDisclosureNest({ ...config, variables: vars, actions });
    const first = { parent: "open", [key]: "colors" };
    const at = (values: Record<string, string>) =>
      menu.destination(read(values));
    const closed = menu.destination((key) => {
      if (key === "flag" || key === page) throw Error("Read an inactive value");
      return null;
    });
    expect(closed).toEqual(at({ parent: "closed" }));
    expect(at(first)).toBe(at({ ...first, [page]: "0", flag: "true" }));
    expect(at(first)).not.toBe(at({ ...first, [page]: "1" }));
    expect(at(first)).not.toBe(at({ ...first, [key]: "fonts" }));
    expect(at(first)).not.toBe(at({ ...first, child: "open" }));
    expect(at({ parent: "open" })).toBe(at({ parent: "open", [page]: "1" }));
    const reordered = buildDisclosureNest({
      ...config,
      actions,
      variables: Object.fromEntries(Object.entries(vars).reverse()),
    });
    expect(reordered.destination(read(first))).toBe(at(first));
  });

  test("a declared key closes at any depth even when its values are not disclosures", () => {
    expect(
      nest
        .inside(parent)
        .map(({ key }) => key)
        .sort(),
    ).toEqual(["child", "flag"]);
    expect(
      [
        ...closeNested(
          nest,
          read({ parent: "open", child: "open", flag: "true" }),
          [{ key: "parent", value: "closed" }],
        ),
      ].sort(),
    ).toEqual(["child", "flag"]);
  });

  test("defaults and unchanged writes leave nested state alone", () => {
    expect(
      closeNested(nest, read({ parent: "open", child: "open" }), [
        { key: "parent", value: "open" },
      ]),
    ).toEqual([]);
    expect(
      closeNested(nest, read({ parent: "open" }), [
        { key: "parent", value: "closed" },
      ]),
    ).toEqual([]);
    expect(nest.defaultOf("flag")).toBe("false");
    expect(nest.defaultOf("child")).toBe("closed");
  });

  test("a batch keeps the values it explicitly writes", () => {
    expect(
      closeNested(nest, read({ parent: "open", child: "open", flag: "true" }), [
        { key: "parent", value: "closed" },
        { key: "child", value: "open" },
      ]),
    ).toEqual(["flag"]);
  });

  test("a shared key holding a member outside the closing parent stays open", () => {
    const inside = ref("accordion", "inside");
    const outside = ref("accordion", "elsewhere");
    const empty = {
      kind: "container",
      direction: "horizontal",
      children: [],
    } as const;
    const shared = buildDisclosureNest({
      ...emptyConfig,
      root: {
        rows: {
          main: {
            kind: "container",
            direction: "vertical",
            children: [
              disclosureNode(
                "parent",
                parent,
                {
                  ...empty,
                  children: [disclosureNode("inside", inside, empty, "drop")],
                },
                "drop",
              ),
              disclosureNode("outside", outside, empty, "drop"),
            ],
          },
        },
      },
    });
    expect(
      closeNested(shared, read({ parent: "open", accordion: "elsewhere" }), [
        { key: "parent", value: "closed" },
      ]),
    ).toEqual([]);
    expect(
      closeNested(shared, read({ parent: "open", accordion: "inside" }), [
        { key: "parent", value: "closed" },
      ]),
    ).toEqual(["accordion"]);
  });

  test("open roots exclude descendants of open menus, including through a closed intermediate", () => {
    const state = read({ parent: "open", child: "open" });
    expect(openRoots(nest, state)).toEqual([parent]);
    expect(openRoots(nest, read({ child: "open" }))).toEqual([child]);
    const defaultOpen = {
      ...nest,
      defaultOf: (key: string) =>
        key === "child" ? "open" : nest.defaultOf(key),
    };
    expect(openRoots(defaultOpen, read({}))).toEqual([]);
  });
});
