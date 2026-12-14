// [LAW:verifiable-goals] Group-sugar acceptance (2de.4), driven through the real
// spine (registerDslConfig + drawDsl), the real loader (parse → merge →
// validate), and the real set-state gate — never a parallel rig:
//
//   1. `{ kind: "group" }` lowers to canonical container/segment nodes and
//      SYNTHESIZES its state var + cycle action + toggle segment under the
//      reserved `groups.` namespace — one declaration, every artifact derived.
//   2. The toggle round trip: closed renders "label ▸" and no body; the click
//      writes the group's name; the next render shows "label ▾" + body; the
//      second click writes "closed". The glyph TRAILS the label it gates.
//   3. Accordion = sibling groups sharing `key`: one key holds one open name,
//      so opening B auto-closes A — no accordion mode, just the shared value.
//   4. Nested disclosure = nested groups with DISTINCT keys; a closed parent
//      hides the whole subtree, and closing it closes what was open inside.
//   5. The loader proves the group invariants (identifier name, unique names,
//      reserved namespace, ancestor/descendant key sharing, one open per key).

import { buildRig } from "../helpers/rig";
import { textOf } from "../../src/render/frame";
import type { Frame } from "../../src/render/frame";
import { linkUrls } from "../helpers/frame";
import { ownValidators } from "../helpers/ambient-chrome";
import { parseAndValidate } from "../../scripts/lib/draw-fixtures/parse-and-validate";
import { listResolvablePaletteNames } from "../../src/themes/policy";
import { deriveActionValidators } from "../../src/daemon/foundations/state-validators";
import { ConfigError } from "../../src/config/dsl-loader";
import { loadChain } from "../helpers/discovered-load";
import { DEFAULT_DSL_CONFIG } from "../../src/config/default-dsl-config";
import type { LayerRole } from "../../src/config/layer-role";
import { effectsOf, landsAt } from "../helpers/click";
import { sessionIdOf } from "../../src/daemon/foundations/session-id";
import {
  LEVEL_KEY,
  viewLevelOf,
} from "../../src/config/view-level";

const S1 = sessionIdOf("s1");

const ALLOWED = new Set(listResolvablePaletteNames());

// Same real-spine harness as dsl-actions: real loader, real render, clicks
// dispatched through the real daemon verb handlers against the derived gate.
function groupsBar(source: string, sessionId = S1) {
  const rig = buildRig({ source, sessionId });
  const render = (): Frame => rig.draw().frame;
  const { click } = rig;
  // Click the toggle whose URL writes `value` to `key` (a group toggle's
  // set-state), regardless of which row it rendered on.
  const clickToggle = async (out: Frame, key: string, value: string): Promise<void> => {
    const url = linkUrls(out).find((u) =>
      effectsOf(u).some((e) => landsAt(rig.config, e, key, value)),
    );
    if (!url) throw new Error(`no toggle writing ${key}=${value} rendered`);
    await click(url);
  };
  return { ...rig, render, clickToggle };
}

// ─── The toggle round trip ───────────────────────────────────────────────────

const DETAILS_SRC = `{
  globals: {},
  segments: {
    metrics: { template: 'METRICS-BODY', bg: 'surface', fg: 'foreground' },
  },
  root: {
    kind: 'container', direction: 'vertical', children: [
      { kind: 'group', name: 'details', label: 'details', children: [
        { kind: 'segment', name: 'metrics' },
      ]},
    ],
  },
}`;

describe("2de.4 — group sugar: toggle round trip", () => {
  test("closed by default: toggle renders ▸, body absent (no blank line)", () => {
    const { render } = groupsBar(DETAILS_SRC);
    const out = textOf(render());
    expect(out).toContain("details ▸");
    expect(out).not.toContain("METRICS-BODY");
    expect(out.split("\n")).toHaveLength(1);
  });

  test("click opens: ▾ + body rendered; second click closes", async () => {
    const { render, clickToggle, sessionState } =
      groupsBar(DETAILS_SRC);
    await clickToggle(render(), "groups.details", "details");
    expect(sessionState.get(S1, "groups.details")).toBe("details");
    const open = textOf(render());
    expect(open).toContain("details ▾");
    expect(open).toContain("METRICS-BODY");
    await clickToggle(render(), "groups.details", "closed");
    expect(textOf(render())).not.toContain("METRICS-BODY");
  });

  test("open: true renders the body before any click", () => {
    const src = DETAILS_SRC.replace(
      "label: 'details',",
      "label: 'details', open: true,",
    );
    const { render } = groupsBar(src);
    const out = textOf(render());
    expect(out).toContain("details ▾");
    expect(out).toContain("METRICS-BODY");
  });

  test("synthesizes var + cycle action + toggle segment under groups.*, and the gate derives", () => {
    const config = parseAndValidate("<test>", DETAILS_SRC, ALLOWED);
    expect(config.variables["groups.details"]).toEqual({
      kind: "state",
      key: "groups.details",
      default: "closed",
    });
    expect(config.actions["groups.details"]).toEqual({
      set: "groups.details",
      cycle: ["closed", "details"],
    });
    expect(config.segments["groups.details"]?.template).toBe(
      '{{ action "groups.details" "details ▸" "details ▾" }}',
    );
    expect(ownValidators(config, deriveActionValidators(config))).toEqual([
      {
        key: "groups.details",
        spec: { kind: "allow-list", allowed: ["closed", "details"] },
      },
    ]);
  });

  test("a label needing escaping survives the template splice", () => {
    const src = DETAILS_SRC.replace(
      "label: 'details',",
      `label: 'say "hi" \\\\ ok',`,
    );
    const { render } = groupsBar(src);
    expect(textOf(render())).toContain('say "hi" \\ ok ▸');
  });
});

// ─── Accordion: siblings sharing a key ───────────────────────────────────────

const ACCORDION_SRC = `{
  globals: {},
  segments: {
    filesBody: { template: 'FILES-BODY', bg: 'surface', fg: 'foreground' },
    toolsBody: { template: 'TOOLS-BODY', bg: 'surface', fg: 'foreground' },
  },
  root: {
    kind: 'container', direction: 'vertical', children: [
      { kind: 'group', name: 'files', label: 'files', key: 'menu', children: [
        { kind: 'segment', name: 'filesBody' },
      ]},
      { kind: 'group', name: 'tools', label: 'tools', key: 'menu', children: [
        { kind: 'segment', name: 'toolsBody' },
      ]},
    ],
  },
}`;

describe("2de.4 — accordion (shared key)", () => {
  test("one key holds one open group: opening B auto-closes A", async () => {
    const { render, clickToggle } = groupsBar(ACCORDION_SRC);
    await clickToggle(render(), "menu", "files");
    let out = textOf(render());
    expect(out).toContain("files ▾");
    expect(out).toContain("FILES-BODY");
    expect(out).toContain("tools ▸");
    expect(out).not.toContain("TOOLS-BODY");
    // B's toggle renders closed (current "files" is outside its cycle domain),
    // so its click writes "tools" — expand B, auto-closing A on the shared key.
    await clickToggle(render(), "menu", "tools");
    out = textOf(render());
    expect(out).toContain("files ▸");
    expect(out).not.toContain("FILES-BODY");
    expect(out).toContain("tools ▾");
    expect(out).toContain("TOOLS-BODY");
  });

  test("the shared key's gate is the union of the sibling cycles", () => {
    const config = parseAndValidate("<test>", ACCORDION_SRC, ALLOWED);
    expect(ownValidators(config, deriveActionValidators(config))).toEqual([
      {
        key: "menu",
        spec: { kind: "allow-list", allowed: ["closed", "files", "tools"] },
      },
    ]);
  });
});

// ─── Nested disclosure: distinct keys ────────────────────────────────────────

describe("2de.4 — nested groups (distinct keys)", () => {
  const SRC = `{
    globals: {},
    segments: {
      leaf: { template: 'LEAF-BODY', bg: 'surface', fg: 'foreground' },
    },
    root: {
      kind: 'container', direction: 'vertical', children: [
        { kind: 'group', name: 'outer', label: 'outer', children: [
          { kind: 'group', name: 'inner', label: 'inner', children: [
            { kind: 'segment', name: 'leaf' },
          ]},
        ]},
      ],
    },
  }`;

  test("nested group synthesizes toggle with depth-derived indent prefix", () => {
    const config = parseAndValidate("<test>", SRC, ALLOWED);
    // outer is depth-0: no indent
    expect(config.segments["groups.outer"]?.template).toBe(
      '{{ action "groups.outer" "outer ▸" "outer ▾" }}',
    );
    // inner is depth-1 (one ancestor group): 2-space leading indent, glyph trails
    expect(config.segments["groups.inner"]?.template).toBe(
      '{{ action "groups.inner" "  inner ▸" "  inner ▾" }}',
    );
  });

  test("a closed parent hides the whole subtree, and closes what was open in it", async () => {
    const { render, clickToggle } = groupsBar(SRC);
    // Closed outer: inner toggle not rendered at all.
    expect(textOf(render())).not.toContain("inner");
    await clickToggle(render(), "groups.outer", "outer");
    let out = textOf(render());
    expect(out).toContain("inner ▸");
    expect(out).not.toContain("LEAF-BODY");
    await clickToggle(render(), "groups.inner", "inner");
    expect(textOf(render())).toContain("LEAF-BODY");
    // Close outer: everything inside vanishes; reopen: inner is closed.
    await clickToggle(render(), "groups.outer", "closed");
    expect(textOf(render())).not.toContain("LEAF-BODY");
    await clickToggle(render(), "groups.outer", "outer");
    out = textOf(render());
    expect(out).toContain("inner ▸");
    expect(out).not.toContain("LEAF-BODY");
  });
});

// ─── Loader invariants ───────────────────────────────────────────────────────

describe("2de.4 — loader proves the group invariants", () => {
  const expectIssue = (src: string, re: RegExp) => {
    try {
      parseAndValidate("<test>", src, ALLOWED);
      throw new Error("expected ConfigError");
    } catch (e) {
      expect(e).toBeInstanceOf(ConfigError);
      expect((e as ConfigError).message).toMatch(re);
    }
  };

  const withGroups = (groups: string, extraSections = "") => `{
    globals: {},
    segments: { body: { template: 'B', bg: 'surface', fg: 'foreground' } },
    ${extraSections}
    root: { kind: 'container', direction: 'vertical', children: [${groups}] },
  }`;

  // Each placement of `body` is its own instance, so a second group's copy
  // carries its own id.
  const group = (fields: string, bodyId = "body") =>
    `{ kind: 'group', ${fields}, children: [{ kind: 'segment', name: 'body', id: '${bodyId}' }] }`;

  test("a non-identifier name is rejected", () => {
    expectIssue(
      withGroups(group(`name: 'my-group', label: 'x'`)),
      /must be an identifier/,
    );
  });

  test("the reserved name 'closed' is rejected", () => {
    expectIssue(
      withGroups(group(`name: 'closed', label: 'x'`)),
      /not the reserved "closed"/,
    );
  });

  test("a missing label is rejected", () => {
    expectIssue(withGroups(group(`name: 'g'`)), /label/);
  });

  test("duplicate group names are rejected", () => {
    expectIssue(
      withGroups(
        `${group(`name: 'g', label: 'a'`)}, ${group(`name: 'g', label: 'b'`)}`,
      ),
      /duplicate group name "g"/,
    );
  });

  test("a user variable under the reserved namespace is rejected", () => {
    expectIssue(
      withGroups(
        group(`name: 'g', label: 'x'`),
        `// reserved-namespace squatter
        variables: { 'groups.mine': { kind: 'literal', value: 'v' } },`,
      ),
      /reserved "groups\." namespace/,
    );
  });

  test("an ancestor and descendant sharing a key are rejected", () => {
    const src = withGroups(
      `{ kind: 'group', name: 'outer', label: 'o', key: 'menu', children: [
         { kind: 'group', name: 'inner', label: 'i', key: 'menu', children: [
           { kind: 'segment', name: 'body' },
         ]},
       ]}`,
    );
    expectIssue(src, /shares key "menu" with its ancestor/);
  });

  test("two open:true groups on one shared key are rejected", () => {
    const src = withGroups(
      `${group(`name: 'a', label: 'a', key: 'menu', open: true`)},
       ${group(`name: 'b', label: 'b', key: 'menu', open: true`)}`,
    );
    expectIssue(src, /both declare open: true/);
  });

  test("sibling groups sharing a key with one open: true parse, default = its name", () => {
    const src = withGroups(
      `${group(`name: 'a', label: 'a', key: 'menu', open: true`)},
       ${group(`name: 'b', label: 'b', key: 'menu'`, "bodyB")}`,
    );
    const config = parseAndValidate("<test>", src, ALLOWED);
    expect(config.variables["groups.a"]).toEqual({
      kind: "state",
      key: "menu",
      default: "a",
    });
    expect(config.variables["groups.b"]).toEqual({
      kind: "state",
      key: "menu",
      default: "a",
    });
  });

  test("a slash-bearing group key is rejected", () => {
    expectIssue(
      withGroups(group(`name: 'g', label: 'x', key: 'a/b'`)),
      /slash-free.*SessionState key/,
    );
  });

  test("an unknown key on a group node is rejected", () => {
    expectIssue(
      withGroups(group(`name: 'g', label: 'x', glyph: '✦'`)),
      /Unknown layout-node key "glyph"/,
    );
  });
});

// ─── Level groups: a view held while the group is open ───────────────────────

describe("level groups", () => {
  // Two level groups inside a menu of the author's own: the menu's body is
  // what holds each, so closing it lets the view go.
  const SRC = `{
    globals: {},
    segments: {
      confirm: { template: 'CONFIRM-BODY', bg: 'surface', fg: 'foreground' },
      other: { template: 'OTHER-BODY', bg: 'surface', fg: 'foreground' },
    },
    root: {
      kind: 'container', direction: 'vertical', children: [
        { kind: 'group', name: 'saveMenu', label: 'save', children: [
          { kind: 'group', name: 'toGlobal', label: 'global', level: 'user', children: [
            { kind: 'segment', name: 'confirm' },
          ]},
          { kind: 'group', name: 'toProject', label: 'project', level: 'project', children: [
            { kind: 'segment', name: 'other' },
          ]},
        ]},
      ],
    },
  }`;

  test("a level group holds the level key, with its level and name as its member", () => {
    const config = parseAndValidate("<test>", SRC, ALLOWED);
    expect(config.variables["groups.toGlobal"]).toEqual({
      kind: "state",
      key: LEVEL_KEY,
      default: "closed",
    });
    expect(
      deriveActionValidators(config).find(({ key }) => key === LEVEL_KEY),
    ).toEqual({
      key: LEVEL_KEY,
      spec: {
        kind: "allow-list",
        // The authored groups', then the bundled save menu's level choices.
        allowed: [
          "closed",
          "user.toGlobal",
          "project.toProject",
          "user.candybar.save",
          "project.candybar.save",
          "local.candybar.save",
        ],
      },
    });
  });

  test("opening a level group asks for its level; another replaces it; closing the menu lets it go", async () => {
    const { render, clickToggle, sessionState, config } = groupsBar(SRC);
    await clickToggle(render(), "groups.saveMenu", "saveMenu");
    await clickToggle(render(), LEVEL_KEY, "user.toGlobal");
    expect(textOf(render())).toContain("CONFIRM-BODY");
    expect(viewLevelOf(sessionState.get(S1, LEVEL_KEY), config)).toBe("user");

    await clickToggle(render(), LEVEL_KEY, "project.toProject");
    const out = textOf(render());
    expect(out).toContain("OTHER-BODY");
    expect(out).not.toContain("CONFIRM-BODY");
    expect(viewLevelOf(sessionState.get(S1, LEVEL_KEY), config)).toBe("project");

    await clickToggle(render(), "groups.saveMenu", "closed");
    expect(viewLevelOf(sessionState.get(S1, LEVEL_KEY), config)).toBe("every");
  });

  const expectIssue = (src: string, re: RegExp) =>
    expect(() => parseAndValidate("<test>", src, ALLOWED)).toThrow(re);
  const levelGroup = (fields: string) => `{
    globals: {},
    segments: { body: { template: 'B', bg: 'surface', fg: 'foreground' } },
    root: { kind: 'container', direction: 'vertical', children: [
      { kind: 'group', name: 'g', label: 'g', level: 'user', ${fields}
        children: [{ kind: 'segment', name: 'body' }] },
    ] },
  }`;

  test("a level group names no key of its own", () => {
    expectIssue(levelGroup(`key: 'mine',`), /both "level" and "key"/);
  });

  test("a plain group cannot hold the level key", () => {
    expectIssue(
      levelGroup(`key: '${LEVEL_KEY}',`).replace("level: 'user', ", ""),
      /cannot be the level key/,
    );
  });

  test("a level group starts closed", () => {
    expectIssue(levelGroup(`open: true,`), /both "level" and open: true/);
  });

  // A view leaves out every file above its level, so a group in one of
  // those files would hide the very toggle that closes its view.
  test("a level group sits in a file its level draws", () => {
    // What leaves the file out of the chain, if anything does.
    const brokenBy = (role: LayerRole, level: LayerRole) =>
      loadChain([{ role, path: `/${role}.json5` }], DEFAULT_DSL_CONFIG, {
        texts: () => levelGroup("").replace("level: 'user'", `level: '${level}'`),
      }).broken.map((e) => e.message);
    expect(brokenBy("project", "user")).toEqual([
      expect.stringMatching(
        /asks for the "user" level, which leaves out this project file/,
      ),
    ]);
    expect(brokenBy("local", "project")).toEqual([
      expect.stringMatching(
        /asks for the "project" level, which leaves out this local file/,
      ),
    ]);
    for (const [role, level] of [
      ["user", "user"],
      ["project", "project"],
      ["project", "local"],
      ["local", "local"],
    ] as const)
      expect(brokenBy(role, level)).toEqual([]);
  });

  test("a level that is no saved level is refused", () => {
    expectIssue(
      levelGroup(`level: 'session',`).replace("level: 'user', ", ""),
      /level/,
    );
  });
});
