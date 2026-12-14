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
  levelMember,
  viewHeld,
  viewLevelOf,
} from "../../src/config/view-level";
import { DISCLOSURE_CLOSED } from "../../src/config/disclosure";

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

describe("the level a session's key holds", () => {
  test("a level group's member names its level", () => {
    for (const level of ["user", "project", "local"] as const)
      expect(viewLevelOf(levelMember(level, "saveTo"))).toBe(level);
  });

  test("an unset key, a closed one, or anything else is every level", () => {
    for (const held of [null, DISCLOSURE_CLOSED, "", "global.x", "x.user"])
      expect(viewLevelOf(held)).toBe("every");
  });

  // A view at local leaves out no file, yet it is held: the menus' idle
  // close ends it as it ends any other.
  test("every saved level is a held view, local included, and every level is none", () => {
    for (const level of ["user", "project", "local"] as const)
      expect(viewHeld(level)).toBe(true);
    expect(viewHeld("every")).toBe(false);
  });
});
