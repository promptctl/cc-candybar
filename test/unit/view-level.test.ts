// The level view's two pure pieces: the config a level draws from
// (src/config/config-snapshot.ts `cutAt`), and the level a session's key
// holds (src/config/view-level.ts).

import {
  cutAt,
  revisionOf,
  type ConfigSnapshot,
  type Layer,
} from "../../src/config/config-snapshot";
import {
  LEVEL_KEY,
  levelMember,
  viewHeld,
  viewLevelOf,
} from "../../src/config/view-level";
import {
  DISCLOSURE_CLOSED,
  disclosureCycleAction,
} from "../../src/config/disclosure";
import { DEFAULT_DSL_CONFIG } from "../../src/config/default-dsl-config";
import type { DslConfig } from "../../src/config/dsl-types";
import type { LayerRole } from "../../src/config/layer-role";

const text = (t: string) => ({ kind: "text", text: t }) as const;
const layer = (
  role: Layer["role"],
  content: Layer["content"],
  listed: Layer["listed"] = {},
): Layer => ({ role, path: `/${role}.json5`, content, listed });

const LISTED = {
  extra: {
    scope: "installed",
    path: "/plugins/extra.json5",
    definition: { kind: "text", text: "{}", dir: "/plugins", storage: "/s" },
  },
} as unknown as Layer["listed"];

const snapshot = (chain: Layer[]): ConfigSnapshot => ({
  chain,
  repo: { standing: "approved", dir: "/repo", unproven: null },
  plugins: [],
  strays: [],
  checkout: null,
  notices: [],
  watch: null,
});

const USER = layer("user", text("{ globals: { theme: 'user' } }"));
const PROJECT = layer("project", text("{ globals: { theme: 'project' } }"), LISTED);
const LOCAL = layer("local", text("{ globals: { theme: 'local' } }"));

describe("the config a level draws from", () => {
  test("a level cuts every file above it and keeps every file at or below it", () => {
    const whole = revisionOf(snapshot([USER, PROJECT, LOCAL]));
    expect(cutAt(whole, "user")?.snapshot.chain).toEqual([
      USER,
      { ...PROJECT, content: { kind: "absent" }, listed: {} },
      { ...LOCAL, content: { kind: "absent" } },
    ]);
    expect(cutAt(whole, "project")?.snapshot.chain).toEqual([
      USER,
      PROJECT,
      { ...LOCAL, content: { kind: "absent" } },
    ]);
  });

  test("a level that leaves out no file cuts nothing", () => {
    const whole = revisionOf(
      snapshot([USER, layer("project", { kind: "absent" }), LOCAL]),
    );
    expect(cutAt(whole, "every")).toBeNull();
    expect(cutAt(whole, "local")).toBeNull();
    const userOnly = revisionOf(
      snapshot([
        USER,
        layer("project", { kind: "absent" }),
        layer("local", { kind: "absent" }),
      ]),
    );
    expect(cutAt(userOnly, "user")).toBeNull();
  });

  test("a file that could not be read is cut like any other", () => {
    const broken = layer("local", { kind: "unreadable", error: "EACCES" });
    const cut = cutAt(revisionOf(snapshot([USER, PROJECT, broken])), "project");
    expect(cut?.snapshot.chain.at(-1)!.content).toEqual({ kind: "absent" });
  });

  // An absent layer counts by its role in a load's identity, so a view at
  // global loads as a chain whose upper files were never written: the two
  // share one load.
  test("a cut loads alike with a chain whose upper files do not exist", () => {
    const cut = cutAt(revisionOf(snapshot([USER, PROJECT, LOCAL])), "user")!;
    const unwritten = revisionOf(
      snapshot([
        USER,
        { ...PROJECT, content: { kind: "absent" }, listed: {} },
        { ...LOCAL, content: { kind: "absent" } },
      ]),
    );
    expect(cut.load).toBe(unwritten.load);
    expect(cut.digest).toBe(unwritten.digest);
  });

  test("one cut per revision and level", () => {
    const whole = revisionOf(snapshot([USER, PROJECT, LOCAL]));
    expect(cutAt(whole, "user")).toBe(cutAt(whole, "user"));
  });
});

// A bar declaring one level group, `saveTo`, asking for `level`.
const declaring = (level: LayerRole): DslConfig => ({
  ...DEFAULT_DSL_CONFIG,
  actions: {
    ...DEFAULT_DSL_CONFIG.actions,
    "groups.saveTo": disclosureCycleAction(
      LEVEL_KEY,
      levelMember(level, "saveTo"),
    ),
  },
});

describe("the level a session's key holds", () => {
  test("the member of a level group the bar declares names its level", () => {
    for (const level of ["user", "project", "local"] as const)
      expect(viewLevelOf(levelMember(level, "saveTo"), declaring(level))).toBe(
        level,
      );
  });

  // A group renamed or removed while its view is open leaves its member in
  // the key, as any disclosure does; it asks for no view.
  test("a member no level group of the bar holds is every level", () => {
    expect(viewLevelOf(levelMember("user", "saveTo"), DEFAULT_DSL_CONFIG)).toBe(
      "every",
    );
    expect(
      viewLevelOf(levelMember("user", "renamed"), declaring("user")),
    ).toBe("every");
    expect(
      viewLevelOf(levelMember("project", "saveTo"), declaring("user")),
    ).toBe("every");
  });

  test("an unset key, a closed one, or anything else is every level", () => {
    for (const held of [null, DISCLOSURE_CLOSED, "", "global.x", "x.user"])
      expect(viewLevelOf(held, declaring("user"))).toBe("every");
  });

  // A view at local leaves out no file, yet it is held: the menus' idle
  // close ends it as it ends any other.
  test("every saved level is a held view, local included, and every level is none", () => {
    for (const level of ["user", "project", "local"] as const)
      expect(viewHeld(level)).toBe(true);
    expect(viewHeld("every")).toBe(false);
  });
});
