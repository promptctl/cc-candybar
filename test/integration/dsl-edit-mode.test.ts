// [LAW:verifiable-goals] brandon-layout-edit-2gc.3 done-gates, driven through
// the real spine (mirroring dsl-layout-edit.test.ts's / dsl-undo-redo.test.ts's
// model one arm over):
//
//   1. The loader proves `insertSegmentFrom`'s ActionDecl shape: persist-only,
//      a from-shaped domain (name or inline array) + literal anchor/relation,
//      and it is a legal arm over a "presets.<name>.root" target alongside
//      removeSegment/insertSegment.
//   2. Every config carries edit mode: the settings menu, synthesized into
//      every config, ensures the toggle and fires it from `✎ arrange`, so even a
//      config that never references `{{ action "edit.toggle" … }}` gets the
//      toggle and its chrome (brandon-settings-menu-d6f).
//   3. A config that DOES reference the toggle gets `edit.mode`/`edit.toggle`
//      synthesized, PLUS per-segment `-`/`+` chrome spliced into every
//      preset's resolved root, gated behind the SAME session var — a splice,
//      never a render-walk branch.
//   4. Toggling edit mode on/off changes what renders (chrome appears/
//      disappears) without registerDslConfig running again — the compiled
//      tree is fixed; only which `when` predicates pass differs.
//   5. `-` (removeSegment) and `+` (insertSegmentFrom via `{{ menu }}`) click
//      through to the REAL daemon handler exactly like a hand-authored
//      layout-op action, stepping the draft's authored layout.
//   6. Remove, add, undo and redo update the preview without writing the
//      file. Save and Cancel end the transaction.
//   7. Edit chrome is ordinary segment/action data — it renders through the
//      SAME padding/style pipeline as hand-authored segments, no
//      special-cased chrome path.

import { withoutCheckout } from "../helpers/working-directory";
import { SAMPLE_REGION } from "../../scripts/lib/draw-fixtures/sample-region.js";
import { drawPayload } from "../../scripts/lib/draw-fixtures/draw-payload";
import { unscriptedRuns } from "../../scripts/lib/draw-fixtures/fake-launcher";
import { textOf } from "../../src/render/frame";
import type { Frame } from "../../src/render/frame";
import { linkUrls, runUnder, truecolorOf } from "../helpers/frame";
import { withoutSettingsLinks } from "../helpers/ambient-chrome";
import { getThemePalette } from "@promptctl/rich-js";
import { parseAndValidate } from "../../scripts/lib/draw-fixtures/parse-and-validate";
import { VariableStore } from "../../src/var-system/store";
import { SourceRegistry } from "../../src/var-system/sources";
import { registerDslConfig } from "../../src/dsl/render";
import { SessionState } from "../../src/renderer/session-state";
import { listResolvablePaletteNames } from "../../src/themes/policy";
import { ConfigError } from "../../src/config/dsl-loader";
import {
  bookedContext,
  clickUrl,
  testVerbContext,
  verbContextWith,
  effectsOf,
  CLICK_VERBS,
} from "../helpers/click";
import { linkClick, landsAt, type DecodedEffect } from "../helpers/click";
import { parseEffects, VERB_DISPATCH } from "../../src/click/wire";
import type { VerbContext } from "../../src/renderer/verbs";
import { encodeLayoutOp } from "../../src/config/layout-ops";
import { layerFlags } from "../../src/config/layer-role";
import {
  EDIT_MODE_ARRANGE,
  EDIT_MODE_KEY,
  EDIT_TOGGLE_ACTION,
} from "../../src/config/loader/edit-mode";
import {
  ADDABLE_DOMAIN,
  EDIT_LIVE_KEY,
  arrangedSegment,
  insertGap,
} from "../../src/config/edit-chrome";
import {
  ADD_GLYPH,
  CONFIGURE_GLYPH,
  REMOVE_GLYPH,
} from "../../src/config/edit-glyphs";
import {
  placementId,
  placementIds,
  walkNodes,
  type ContainerNode,
  type DslConfig,
  type RootFragment,
  type SegmentNode,
} from "../../src/config/dsl-types";
import { templateActionRefs } from "../../src/config/loader/refs";
import { fragmentNode } from "../../src/config/root";
import { durableConfig, type DurableConfig } from "../helpers/durable-config";
import { contrastRatio } from "@promptctl/rich-js";
import { TEXT_MIN_CONTRAST } from "../../src/themes/decor";
import { menuMember, menuStateKey } from "../../src/config/menu-keys";
import { instantAt } from "../../src/utils/instant";
import { heldClock } from "../helpers/held-clock";
import { FIXED_PLACEMENTS } from "../../src/config/door";
import { sessionIdOf } from "../../src/daemon/foundations/session-id";
import { NO_LAYERS } from "../helpers/history-step";
import { EDIT_NS, MENU_NS } from "../../src/config/reserved-names";

const S1 = sessionIdOf("s1");

// The colours drawn at `text`'s first character, as hex; either is undefined
// when none is (a cell drawn with no fill has no bg).
function paintAt(
  rendered: Frame,
  text: string,
): { fg: string | undefined; bg: string | undefined } {
  const run = runUnder(rendered, text);
  expect(run).toBeDefined();
  return { fg: run!.fg, bg: run!.bg };
}

function colorsAt(rendered: Frame, text: string): { fg: string; bg: string } {
  const { fg, bg } = paintAt(rendered, text);
  expect(fg).toBeDefined();
  expect(bg).toBeDefined();
  return { fg: fg!, bg: bg! };
}

const ALLOWED = new Set(listResolvablePaletteNames());

function opts(width = Number.POSITIVE_INFINITY) {
  return {
    endcaps: "powerline" as const,
    colorCompatibility: "truecolor" as const,
    wrap: true,
    padding: 0,
    width,
  };
}

function ownUrls(rendered: Frame): string[] {
  const urls = linkUrls(rendered);
  // The global settings menu and the edit toggle it reaches are on every bar;
  // this file's assertions are about the fixture's OWN clickable regions.
  return withoutSettingsLinks(urls);
}

function segmentNamesOf(root: RootFragment): string[] {
  const out: string[] = [];
  for (const node of walkNodes(fragmentNode(root))) {
    if (node.kind === "segment") out.push(node.name);
  }
  return out;
}

// The bundled base config every test starts from: a two-segment row plus a
// trigger segment referencing `edit.toggle` (the ONE thing that opts a
// config into edit mode). No `presets:` block — the floor preset ("default")
// carries the config's own root.
const BASE = `{
  globals: {},
  segments: {
    directory: { template: 'd', bg: 'surface', fg: 'foreground' },
    git: { template: 'g', bg: 'surface', fg: 'foreground' },
    gitPr: { template: 'p', bg: 'surface', fg: 'foreground' },
    trigger: { template: '{{ action "edit.toggle" "e" }}', bg: 'surface', fg: 'foreground' },
  },
  root: { v: [ { h: ['directory', 'git'] }, 'trigger' ] },
  presets: {},
}`;

// [LAW:one-source-of-truth] The config FILE is the durable store a `-`/`+`
// click edits (candybar-config-dqe). One fixture for the whole file — every
// test gets a fresh temp config root, whether or not it clicks — so there is
// no per-describe "does this one need a file" decision to get wrong.
let durable: DurableConfig;
beforeEach(() => {
  durable = durableConfig("cc-candybar-editmode-");
});
afterEach(() => {
  durable.dispose();
});

// Full real-spine harness: real loader, real render, clicks dispatched
// through the real daemon verb handlers against BOTH derived gates (set for
// SessionState — the toggle, the menu's own disclosure — and persist for the
// config file — the remove/insert ops). The runtime parses `src` for the
// render AND writes the same text as the session's config file, so the tree
// a click edits is the tree the bar rendered — the daemon's own situation.
function buildEditRuntime(src: string, sessionId = S1) {
  durable.write(src);
  const config = parseAndValidate("<test>", src, ALLOWED);
  const sessionState = new SessionState();
  durable.seedOrigin(sessionState, sessionId);
  const clock = heldClock(new Date(0));
  let store = new VariableStore(clock);
  const base = testVerbContext(
    sessionState,
    durable.historyFor,
    undefined,
    durable.host,
    clock,
  );
  const history = base.history;
  const context = bookedContext(sessionState, sessionId)!;
  const draftText = () =>
    base.edits.revision(context.durable.origin, sessionId)?.snapshot.chain
      .find((layer) => layer.role === "user")?.content;
  let loaded = src;
  let authored = config;
  let registry = new SourceRegistry({ store, region: SAMPLE_REGION, defaultEmptyValue: "", sessionState: base.edits.view });
  let compiled = registerDslConfig(config, registry, withoutCheckout(process.cwd()));
  const effective = () => {
    const draft = draftText();
    const text = draft?.kind === "text" ? draft.text : durable.text() ?? "{}";
    if (text !== loaded) {
      loaded = text;
      authored = parseAndValidate("<test>", text, ALLOWED);
      registry.dispose();
      store = new VariableStore(clock);
      registry = new SourceRegistry({ store, region: SAMPLE_REGION, defaultEmptyValue: "", sessionState: base.edits.view });
      compiled = registerDslConfig(authored, registry, withoutCheckout(process.cwd()));
    }
    return authored;
  };
  const render = (width?: number): Frame =>
    drawPayload(
      effective(),
      compiled,
      store,
      registry,
      {
        session_id: sessionId,
        project_dir: "/tmp/proj",
        history: base.edits.depth(sessionId, history),
        layers: layerFlags(["user"]),
      },
      instantAt(clock),
      opts(width),
    ).frame;
  const ctx: VerbContext = verbContextWith(base, { configFor: effective });
  const click = (url: string): Promise<void> => clickUrl(url, ctx);
  // Whether an effect can land `member` at `key`: a write of it, or a step
  // through a cycle over the key that holds it (a cycle names no member).
  const lands = (e: DecodedEffect, key: string, member: string): boolean =>
    landsAt(effective(), e, key, member);
  return { config, store, render, click, ctx, history, sessionState, lands };
}

// ─── loader: insertSegmentFrom's ActionDecl shape ─────────────────────────

describe("insertSegmentFrom loader shape", () => {
  const base = (actions: string, presets = "{}") => `{
    globals: {},
    actions: ${actions},
    segments: {
      directory: { template: 'd', bg: 'surface', fg: 'foreground' },
      git: { template: 'g', bg: 'surface', fg: 'foreground' },
    },
    root: { h: ['directory', 'git'] },
    presets: ${presets},
  }`;

  test("insertSegmentFrom + anchor + relation parses with a domain NAME", () => {
    const config = parseAndValidate(
      "<test>",
      base(
        `{ ins: { persist: 'presets.default.root', insertSegmentFrom: 'themes', anchor: 'git', relation: 'before' } }`,
      ),
      ALLOWED,
    );
    expect(config.actions.ins).toEqual({
      persist: "presets.default.root",
      layer: "user",
      insertSegmentFrom: "themes",
      anchor: "git",
      relation: "before",
    });
  });

  test("insertSegmentFrom accepts an INLINE array domain", () => {
    const config = parseAndValidate(
      "<test>",
      base(
        `{ ins: { persist: 'presets.default.root', insertSegmentFrom: ['gitPr'], anchor: 'git', relation: 'after' } }`,
      ),
      ALLOWED,
    );
    expect(config.actions.ins).toEqual({
      persist: "presets.default.root",
      layer: "user",
      insertSegmentFrom: ["gitPr"],
      anchor: "git",
      relation: "after",
    });
  });

  test("insertSegmentFrom without anchor is rejected", () => {
    expect(() =>
      parseAndValidate(
        "<test>",
        base(
          `{ ins: { persist: 'presets.default.root', insertSegmentFrom: 'themes', relation: 'before' } }`,
        ),
        ALLOWED,
      ),
    ).toThrow(ConfigError);
  });

  test("a literal insertSegment and a domain-sourced insertSegmentFrom never both match one action", () => {
    // Both arms declared together is two value sources on one action — the
    // ordinary "exactly one" rejection, not a spurious double-match via the
    // anchor/relation fields the two arms share.
    expect(() =>
      parseAndValidate(
        "<test>",
        base(
          `{ ins: { persist: 'presets.default.root', insertSegment: 'directory', insertSegmentFrom: 'themes', anchor: 'git', relation: 'before' } }`,
        ),
        ALLOWED,
      ),
    ).toThrow(/declares exactly one value source/);
  });

  test("insertSegmentFrom has no `set` counterpart — persist only", () => {
    expect(() =>
      parseAndValidate(
        "<test>",
        base(
          `{ ins: { set: 'presets.default.root', insertSegmentFrom: 'themes', anchor: 'git', relation: 'before' } }`,
        ),
        ALLOWED,
      ),
    ).toThrow(ConfigError);
  });
});

// ─── demand-driven synthesis ────────────────────────────────────────────────

describe("edit mode is in every config", () => {
  test("a config never referencing edit.toggle still gets the toggle and its chrome", () => {
    const config = parseAndValidate(
      "<test>",
      `{
        globals: {},
        segments: { directory: { template: 'd', bg: 'surface', fg: 'foreground' } },
        root: 'directory',
        presets: {},
      }`,
      ALLOWED,
    );
    expect(config.actions[EDIT_TOGGLE_ACTION]).toBeDefined();
    expect(config.variables[EDIT_MODE_KEY]).toBeDefined();
    // The chrome is spliced into the floor preset's root; `config.root` — the
    // config's own declared tree — is untouched, byte-for-byte.
    expect(segmentNamesOf(config.root)).toEqual(["directory"]);
    expect(
      segmentNamesOf(config.presets.default!.root!).some((n) =>
        n.startsWith("edit."),
      ),
    ).toBe(true);
  });

  test("a config referencing edit.toggle gets the toggle var + action synthesized", () => {
    const config = parseAndValidate("<test>", BASE, ALLOWED);
    expect(config.actions[EDIT_TOGGLE_ACTION]).toEqual({
      set: EDIT_MODE_KEY,
      cycle: ["closed", EDIT_MODE_ARRANGE],
    });
    expect(config.actions["edit.unconfigure"]).toEqual({
      set: "edit.configure",
      to: "closed",
    });
    // Arranging lives inside the settings door: closing it leaves edit mode.
    expect(config.variables[EDIT_MODE_KEY]).toEqual({
      kind: "state",
      key: EDIT_MODE_KEY,
      default: "closed",
      within: [
        { variable: "candybar.menu", key: "candybar.menu", member: "open" },
      ],
    });
  });

  // Regression for edit-mode.ts's fileWantsEditMode, which scanned only
  // template/bg/fg — a toggle reference reachable only through a segment's
  // own `partials` body never triggered synthesis (candybar-templates-zh8b.53s).
  test("edit.toggle referenced only inside a partial still triggers synthesis", () => {
    const config = parseAndValidate(
      "<test>",
      `{
        globals: {},
        segments: {
          directory: { template: 'd', bg: 'surface', fg: 'foreground' },
          trigger: {
            template: '{{ template "e" . }}',
            partials: { e: '{{ action "edit.toggle" "e" }}' },
            bg: 'surface',
            fg: 'foreground',
          },
        },
        root: { h: ['directory', 'trigger'] },
        presets: {},
      }`,
      ALLOWED,
    );
    expect(config.actions[EDIT_TOGGLE_ACTION]).toBeDefined();
    expect(config.variables[EDIT_MODE_KEY]).toBeDefined();
  });

  test("a user name under the reserved edit. namespace is a load error even when edit mode is unused", () => {
    expect(() =>
      parseAndValidate(
        "<test>",
        `{
          globals: {},
          segments: { 'edit.mine': { template: 'x', bg: 'surface', fg: 'foreground' } },
          root: 'edit.mine',
          presets: {},
        }`,
        ALLOWED,
      ),
    ).toThrow(/reserved "edit\." namespace/);
  });
});

// ─── chrome synthesis: what gets spliced in ────────────────────────────────

describe("edit chrome: what's spliced into the resolved preset root", () => {
  test("every ordinary segment gets a `-`, every gap gets a `+`", () => {
    const config = parseAndValidate("<test>", BASE, ALLOWED);
    const names = segmentNamesOf(config.presets.default!.root!);
    // Original content untouched:
    expect(names).toEqual(
      expect.arrayContaining(["directory", "git", "trigger"]),
    );
    // One `-` and one name label per content segment — directory, git, AND
    // trigger: nothing about hosting `{{ action "edit.toggle" }}` makes a
    // segment special to the SPLICE (it only excludes names under a reserved
    // namespace, and "trigger" is an ordinary user-chosen name).
    const removes = Object.entries(config.actions)
      .filter(([, a]) => "removeSegment" in a)
      .map(([, a]) => (a as { removeSegment: string }).removeSegment)
      .sort();
    expect(removes).toEqual(["directory", "git", "trigger"]);
    const labelled = names
      .filter((n) => n.startsWith("edit."))
      .map(arrangedSegment)
      .filter((n) => n !== undefined);
    expect(labelled.sort()).toEqual([...FIXED_PLACEMENTS, "directory", "git", "trigger"].sort());
    // N+1 `+` positions per row, each in its own cell (a segment's `-` is
    // drawn inside the segment's own cell): 3 for the 2-segment row (before
    // directory, after directory, after git) + 2 for the single-segment
    // trigger row (before, after) = 5.
    const inserts = names.filter((n) =>
      n.startsWith("edit.default.insertSeg."),
    );
    expect(inserts).toHaveLength(5);
  });

  test("edit-mode's OWN synthesized chrome segments are exempt from further chrome", () => {
    const config = parseAndValidate("<test>", BASE, ALLOWED);
    const names = segmentNamesOf(config.presets.default!.root!);
    // None of the "edit.default.remove*"/"edit.default.insert*" segments
    // themselves get a nested "-"/"+" — the splice recurses into containers
    // only, and `isChromeExempt` excludes every "edit." name outright.
    for (const n of names) {
      if (!n.startsWith("edit.")) continue;
      expect(names.map(arrangedSegment)).not.toContain(n);
    }
  });

  test("every `+` ranges the one addable domain", () => {
    const config = parseAndValidate("<test>", BASE, ALLOWED);
    const inserts = Object.entries(config.actions).filter(
      (
        e,
      ): e is [
        string,
        Extract<
          (typeof config.actions)[string],
          { insertSegmentFrom: unknown }
        >,
      ] => "insertSegmentFrom" in e[1],
    );
    expect(inserts.length).toBeGreaterThan(0);
    for (const [, a] of inserts) {
      expect(a.insertSegmentFrom).toBe(ADDABLE_DOMAIN);
    }
  });

  test("a segment's `-` is drawn inside its own cell, in both views", () => {
    // Inside the cell means on the segment's own node, as its lead — not a
    // sibling cell a joiner separates from it. Both the live content node and
    // the name label that stands in for it carry it.
    const config = parseAndValidate("<test>", BASE, ALLOWED);
    const leads = new Map<string, string>();
    for (const node of walkNodes(fragmentNode(config.presets.default!.root!))) {
      if (node.kind === "segment" && node.lead !== undefined) {
        leads.set(node.name, node.lead);
      }
    }
    const removal = (lead: string | undefined) =>
      /"(edit\.default\.remove\.[^"]+)"/.exec(lead ?? "")?.[1];
    for (const seg of ["directory", "git", "trigger"]) {
      const remove = removal(leads.get(seg));
      expect(config.actions[remove!]).toMatchObject({ removeSegment: seg });
      expect(removal(leads.get(`edit.label:${seg}:${seg}`))).toBe(remove);
    }
  });

  // A fill cell's pad is part of its content, so the `🔧` rides AFTER the pad,
  // against the cell's far edge — never stranded mid-cell with the pad beyond it
  // — and the `-` leads the content, outside its sizing.
  test("a fill segment's `-` leads and its `🔧` sits after the leftover width it absorbed", async () => {
    const src = BASE.replace(
      "directory: { template: 'd',",
      "directory: { width: 'fill', template: 'd',",
    );
    const { lands, render, click } = buildEditRuntime(src);
    const open = (key: string, member: string) =>
      ownUrls(render()).find((u) =>
        effectsOf(u).some((e) => lands(e, key, member)),
      )!;
    await click(open(EDIT_MODE_KEY, EDIT_MODE_ARRANGE));
    await click(open(EDIT_LIVE_KEY, "open"));
    // Leave room for the fixed controls and enough space for the fill pad.
    const row = textOf(render(120))
      .split("\n")
      .find((line) => line.includes(`${REMOVE_GLYPH}d`))!;
    expect(row).toMatch(new RegExp(`${REMOVE_GLYPH}d {4,}${CONFIGURE_GLYPH}`));
  });

  test("a segment that fails to render keeps its `-` beside its ⚠", async () => {
    const src = BASE.replace(
      "template: 'g',",
      `template: '{{ fail "boom" }}',`,
    );
    const { lands, render, click } = buildEditRuntime(src);
    const open = (key: string, member: string) =>
      ownUrls(render()).find((u) =>
        effectsOf(u).some((e) => lands(e, key, member)),
      )!;
    await click(open(EDIT_MODE_KEY, EDIT_MODE_ARRANGE));
    await click(open(EDIT_LIVE_KEY, "open"));
    const out = render();
    expect(textOf(out)).toMatch(
      new RegExp(`${REMOVE_GLYPH}⚠ git: [^\n]*${CONFIGURE_GLYPH}`),
    );
    expect(ownUrls(out).some((u) => u.includes("remove%253Agit"))).toBe(true);
  });

  // The red `✖` is floored against the ground it is DRAWN on. A segment
  // with something open under it wears its band's state colour, not its
  // closed background, so the floor is measured against that.
  test("an open segment's `✖` stays legible on the state colour it wears", async () => {
    const src = BASE.replace(
      "segments: {",
      `actions: { pick: { set: 'pick', from: ['a', 'b'] } },
  segments: {
    picky: { template: '{{ menu "pick" "m" }}' },`,
    )
      .replace(
        "{ h: ['directory', 'git'] }",
        "{ h: ['directory', 'picky', 'git'] }",
      )
      .replace(
        "variables: {",
        "variables: {\n    pick: { kind: 'state', key: 'pick', default: 'a' },",
      );
    const { lands, render, click } = buildEditRuntime(src);
    const open = (key: string, member: string) =>
      ownUrls(render()).find((u) =>
        effectsOf(u).some((e) => lands(e, key, member)),
      )!;
    await click(open(EDIT_MODE_KEY, EDIT_MODE_ARRANGE));
    await click(open(EDIT_LIVE_KEY, "open"));
    await click(
      open(
        menuStateKey(
          { preset: "default", id: "picky", segment: "picky" },
          "pick",
          undefined,
        ),
        menuMember("pick"),
      ),
    );
    const { fg, bg } = colorsAt(render(), `${REMOVE_GLYPH}m`);
    expect(
      contrastRatio(truecolorOf(fg), truecolorOf(bg)),
    ).toBeGreaterThanOrEqual(TEXT_MIN_CONTRAST);
  });

  // An insertion point is drawn on no fill: its `✚` is green text on the
  // terminal's own ground, where `✖` sits inside its placement's cell.
  test("`✚` is drawn on no fill, `✖` on its segment's own cell", async () => {
    const { lands, render, click } = buildEditRuntime(BASE);
    const toggle = ownUrls(render()).find((u) =>
      effectsOf(u).some(
        (e) => lands(e, EDIT_MODE_KEY, EDIT_MODE_ARRANGE),
      ),
    )!;
    await click(toggle);
    const out = render();
    const add = paintAt(out, ADD_GLYPH);
    expect(add.fg).toBeDefined();
    expect(add.bg).toBeUndefined();
    expect(paintAt(out, REMOVE_GLYPH).bg).toBeDefined();
  });

  test("edit mode leads with ✓ done, top left, and it leaves edit mode", async () => {
    const { lands, render, click } = buildEditRuntime(BASE);
    const toggle = ownUrls(render()).find((u) =>
      effectsOf(u).some(
        (e) => lands(e, EDIT_MODE_KEY, EDIT_MODE_ARRANGE),
      ),
    )!;
    await click(toggle);
    const [first] = textOf(render()).split("\n");
    expect(first).toContain("✓ done");
    expect(first).not.toMatch(/directory|git|trigger/);
    const done = ownUrls(render()).find((u) =>
      effectsOf(u).some((e) => e.verb === "save"),
    );
    expect(done).toBeDefined();
    await click(done!);
    expect(textOf(render())).not.toContain("✓ done");
  });

  test("chrome segments are gated behind edit.mode — absent from render when closed", () => {
    const { render } = buildEditRuntime(BASE);
    const out = textOf(render());
    expect(out).not.toContain(REMOVE_GLYPH); // no `-` rendered while closed
  });

  test("no render-walk branch: drawDsl's own source never mentions edit mode", () => {
    // [LAW:dataflow-not-control-flow] The chrome is spliced tree nodes with
    // an ordinary `when`; drawDsl (the ONE render path, called verbatim by
    // the daemon and check alike) needed zero edits for this feature, and
    // this asserts that structurally rather than by promise.
    const fs = require("node:fs") as typeof import("node:fs");
    const src = fs.readFileSync(
      require.resolve("../../src/dsl/render.ts"),
      "utf8",
    );
    expect(src).not.toMatch(/edit\.mode|editMode|EDIT_MODE/);
  });
});

// ─── names view: every placed segment is manageable, rendering or not ──────

// [LAW:one-source-of-truth] Edit chrome is named by the placement it serves,
// so an add, removal or move elsewhere hands no open menu, page or list to a
// neighbour.
describe("edit chrome names follow their placement, not the walk", () => {
  // Every chrome name the spliced tree holds for one placement: the segments
  // of its unit (the row's leading `+` host when it leads, its label, the `+`
  // host after it), the actions its `✖` and `🔧` call, and its draft
  // variables. Read off the tree, so a name spelled any other way is seen.
  function chromeNamesOf(config: DslConfig, id: string): string[] {
    const rows = [...walkNodes(fragmentNode(config.presets.default!.root!))]
      .filter((n): n is ContainerNode => n.kind === "container")
      .map((c) => c.children);
    for (const row of rows) {
      const at = row.findIndex(
        (n) =>
          n.kind === "segment" &&
          placementId(n) === id &&
          n.drafts !== undefined,
      );
      if (at === -1) continue;
      const cell = row[at] as SegmentNode;
      const named = (i: number): string[] => {
        const n = row[i];
        return n?.kind === "segment" && n.name.startsWith("edit.")
          ? [n.name]
          : [];
      };
      const leading = named(at - 2).filter((n) => n.includes(".insertSeg."));
      const calls = [cell.lead, cell.trail].flatMap((t) =>
        t === undefined ? [] : templateActionRefs(t, {}).map(({ name }) => name),
      );
      return [
        ...leading,
        ...named(at - 1),
        ...named(at + 1),
        ...calls,
        ...Object.values(cell.drafts!).map((d) => d.variable),
      ].sort();
    }
    throw new Error(`no placement ${id} in the spliced tree`);
  }

  const withRows = (rows: string) =>
    BASE.replace(
      "root: { v: [ { h: ['directory', 'git'] }, 'trigger' ] },",
      `root: { v: ${rows} },`,
    );

  test.each([
    ["in its row", "[ { h: ['directory', 'gitPr', 'git'] }, 'trigger' ]"],
    ["in an earlier row", "[ { h: ['gitPr'] }, { h: ['directory', 'git'] }, 'trigger' ]"],
  ])("an add %s renames no other placement's chrome", (_where, rows) => {
    const before = parseAndValidate("<test>", BASE, ALLOWED);
    const after = parseAndValidate("<test>", withRows(rows), ALLOWED);
    for (const id of ["git", "trigger", "directory"]) {
      const kept = chromeNamesOf(before, id);
      // Its unit's segments, its two actions and a draft variable at least.
      expect(kept.length).toBeGreaterThan(3);
      expect(chromeNamesOf(after, id)).toEqual(kept);
    }
  });

  test("a removal leaves the next placement's names, and gives it the leading gap", () => {
    const before = parseAndValidate("<test>", BASE, ALLOWED);
    const after = parseAndValidate(
      "<test>",
      withRows("[ { h: ['git'] }, 'trigger' ]"),
      ALLOWED,
    );
    const kept = chromeNamesOf(before, "git");
    const now = chromeNamesOf(after, "git");
    expect(now).toEqual(expect.arrayContaining(kept));
    expect(now.filter((n) => !kept.includes(n))).toEqual([
      insertGap("default", "git", "before").host,
    ]);
  });

  // `ident` would merge these two ids; their chrome must stay apart.
  test("placements whose ids differ only in punctuation get distinct chrome", () => {
    const config = parseAndValidate(
      "<test>",
      withRows(
        "[ { h: [{ seg: 'git', id: 'git-2' }, { seg: 'git', id: 'git_2' }] }, 'trigger' ]",
      ),
      ALLOWED,
    );
    const dash = chromeNamesOf(config, "git-2");
    const under = chromeNamesOf(config, "git_2");
    expect(dash.length).toBeGreaterThan(3);
    expect(under.length).toBeGreaterThan(3);
    expect(dash.filter((n) => under.includes(n))).toEqual([]);
  });

  // The premise the names stand on: within a preset tree, every placement's
  // id is its own, with the settings menu and edit chrome spliced in.
  test("every placement id in the default config's preset trees is distinct", () => {
    const config = parseAndValidate("<test>", "{}", ALLOWED);
    for (const preset of Object.values(config.presets)) {
      const ids = placementIds(fragmentNode(preset.root!));
      expect(ids.filter((id, i) => ids.indexOf(id) !== i)).toEqual([]);
    }
  });
});

describe("edit mode shows the arrangement: each content cell reads as its name", () => {
  // `idle` hides itself by its own `when`, in a row and as a row of its own.
  const HIDDEN = BASE.replace(
    "gitPr: { template: 'p', bg: 'surface', fg: 'foreground' },",
    "gitPr: { template: 'p', bg: 'surface', fg: 'foreground' },\n    idle: { template: 'IDLE', when: '{{ false }}' },\n    alone: { template: 'ALONE', when: '{{ false }}' },\n    boxed: { template: 'BOXED' },",
  ).replace(
    "root: { v: [ { h: ['directory', 'git'] }, 'trigger' ] },",
    "root: { v: [ { h: ['directory', 'idle', 'git'] }, 'alone', { h: ['boxed'], when: '{{ false }}' }, 'trigger' ] },",
  );
  const removesOf = (rendered: Frame): string[] =>
    ownUrls(rendered).flatMap((u) =>
      effectsOf(u)
        .filter((e) => e.verb === "apply-layout-op")
        .map((e) => String(e.args[3])),
    );

  test("a segment its own `when` or its container's hides still shows its name and its `-`", async () => {
    const { lands, render, click } = buildEditRuntime(HIDDEN);
    const closed = textOf(render());
    expect(closed).not.toMatch(/idle|alone|boxed|IDLE|ALONE|BOXED/);
    // A hidden segment that is a whole row leaves no blank line behind.
    expect(closed.split("\n").some((line) => line.trim() === "")).toBe(false);

    const toggle = ownUrls(render()).find((u) =>
      effectsOf(u).some(
        (e) => lands(e, EDIT_MODE_KEY, EDIT_MODE_ARRANGE),
      ),
    )!;
    await click(toggle);
    const names = render();
    expect(textOf(names)).toMatch(/directory.*idle.*git/);
    expect(textOf(names)).toContain("alone");
    expect(textOf(names)).toContain("boxed");
    expect(textOf(names)).not.toMatch(/IDLE|ALONE|BOXED|\bd\b|\bg\b/);
    expect(removesOf(names)).toEqual(
      expect.arrayContaining(
        ["idle", "alone", "boxed", "directory"].map((target) =>
          encodeLayoutOp({ op: "remove", target }),
        ),
      ),
    );

    // Live: the real output returns and the hidden segment stays hidden. Its
    // `-` goes with it, since the `-` is drawn inside the segment's own cell;
    // the names view above is where a hidden segment is removed.
    const live = ownUrls(names).find((u) =>
      effectsOf(u).some(
        (e) => lands(e, EDIT_LIVE_KEY, "open"),
      ),
    )!;
    await click(live);
    const shown = render();
    expect(textOf(shown)).not.toMatch(/idle|alone|boxed|IDLE|ALONE|BOXED/);
    expect(textOf(shown)).toMatch(/d.*g/);
    expect(removesOf(shown)).not.toContain(
      encodeLayoutOp({ op: "remove", target: "idle" }),
    );
  });

  // The settings menu's synthesis, not withTrailingCell, lifts a gated root
  // under an ungated wrapper row (the door's), so the tail lands outside the
  // gate; edit mode needs `session.id`, which always brings the menu.
  test("`☐ Live View` under a gated root cannot hide the toggle that brings the names view back", async () => {
    const { lands, render, click, ctx } = buildEditRuntime(
      BASE.replace(
        "root: { v: [ { h: ['directory', 'git'] }, 'trigger' ] },",
        "root: { v: [ { h: ['directory', 'git'] }, 'trigger' ], when: '{{ false }}' },",
      ),
    );
    await CLICK_VERBS.get("set-state")!(`${S1}/${EDIT_MODE_KEY}/${EDIT_MODE_ARRANGE}`, ctx);
    const liveToggle = (rendered: Frame, to: string): string | undefined =>
      ownUrls(rendered).find((u) =>
        effectsOf(u).some(
          (e) => lands(e, EDIT_LIVE_KEY, to),
        ),
      );
    await click(liveToggle(render(), "open")!);
    const live = render();
    expect(textOf(live)).not.toMatch(/directory|\bd\b/);
    // The way back survives the root hiding.
    await click(liveToggle(live, "closed")!);
    expect(textOf(render())).toMatch(/directory.*git/);
  });

  test("only a name label stands for a segment in the arrangement, whatever the presets are called", () => {
    // A preset named "label" puts its own chrome under `edit.label.`.
    const config = parseAndValidate(
      "<test>",
      BASE.replace(
        "presets: {},",
        "presets: { label: { root: { v: [ { h: ['git', 'directory'] } ] } } },",
      ),
      ALLOWED,
    );
    const stands = Object.keys(config.segments)
      .filter((n) => n.startsWith("edit."))
      .map(arrangedSegment)
      .filter((n) => n !== undefined);
    expect(stands.sort()).toEqual([...FIXED_PLACEMENTS, "directory", "git", "trigger"].sort());
  });
});

// ─── end-to-end: toggle, remove, insert-via-menu, undo twice ──────────────

describe("edit mode click flow: toggle → remove → insert (menu) → undo × 2", () => {
  test("toggling edit mode on makes the `-` chrome render; off hides it again", async () => {
    const { lands, render, click } = buildEditRuntime(BASE);
    const before = textOf(render());
    expect(before).not.toContain(REMOVE_GLYPH);

    const toggleUrl = ownUrls(render()).find((u) =>
      effectsOf(u).some(
        (e) => lands(e, EDIT_MODE_KEY, EDIT_MODE_ARRANGE),
      ),
    )!;
    expect(toggleUrl).toBeDefined();
    await click(toggleUrl);

    const opened = textOf(render());
    expect(opened).toContain(REMOVE_GLYPH);
    // Edit mode shows each content cell as its segment's name, so the
    // trigger reads "trigger" until `☐ Live View` puts the live output back.
    expect(opened).toContain("trigger");
    expect(opened).not.toContain(" e ");
    const liveUrl = ownUrls(render()).find((u) =>
      effectsOf(u).some(
        (e) => lands(e, EDIT_LIVE_KEY, "open"),
      ),
    )!;
    await click(liveUrl);

    const closeUrl = ownUrls(render()).find((u) =>
      effectsOf(u).some(
        (e) => lands(e, EDIT_MODE_KEY, "closed"),
      ),
    )!;
    await click(closeUrl);
    expect(textOf(render())).not.toContain("-");
  });

  test("remove, insert, undo twice and redo twice preview each step without writing the file", async () => {
    const { lands, render, click, ctx } = buildEditRuntime(BASE);
    const original = durable.text()!;
    // A placement of `seg`: its own name, or the fresh id an insert gave it.
    const placed = (seg: string) =>
      ownUrls(render()).some((url) =>
        effectsOf(url).some((effect) =>
          effect.verb === "apply-layout-op" &&
          new RegExp(`^${encodeLayoutOp({ op: "remove", target: seg })}(-[0-9a-f]{6})?$`).test(
            String(effect.args[3]),
          ),
        ),
      );

    // Open edit mode.
    const openUrl = ownUrls(render()).find((u) =>
      effectsOf(u).some(
        (e) => lands(e, EDIT_MODE_KEY, EDIT_MODE_ARRANGE),
      ),
    )!;
    await click(openUrl);

    // Remove "directory" via its `-`.
    const removeUrl = ownUrls(render()).find((u) =>
      effectsOf(u).some(
        (e) =>
          e.verb === "apply-layout-op" &&
          e.args[3] === encodeLayoutOp({ op: "remove", target: "directory" }),
      ),
    )!;
    expect(removeUrl).toBeDefined();
    await click(removeUrl);
    // The file's own root is the edited tree, in the authoring grammar.
    expect(placed("directory")).toBe(false);
    expect(ctx.history.history(S1).past).toHaveLength(0);

    // Open each remaining insertion menu and pick gitPr beside git.
    for (const menuOpenUrl of ownUrls(render()).filter((u) =>
      effectsOf(u).some(
        (e) =>
          (e.verb === "set-state" || e.verb === "ring-state") &&
          String(e.args[1]).startsWith(`${EDIT_NS}${MENU_NS}`),
      ),
    )) {
      await click(menuOpenUrl);
    }

    const pickUrl = ownUrls(render()).find((u) =>
      effectsOf(u).some(
        (e) =>
          e.verb === "apply-layout-op" &&
          decodeURIComponent(String(e.args[3])).startsWith("insert:gitPr:git:"),
      ),
    )!;
    expect(pickUrl).toBeDefined();
    await click(pickUrl);
    expect(placed("gitPr")).toBe(true);
    expect(placed("directory")).toBe(false);

    const undo = CLICK_VERBS.get("undo")!;
    const redo = CLICK_VERBS.get("redo")!;
    await undo("s1", ctx);
    expect(placed("gitPr")).toBe(false);
    await undo("s1", ctx);
    expect(placed("directory")).toBe(true);
    await redo("s1", ctx);
    await redo("s1", ctx);
    expect(placed("gitPr")).toBe(true);
    expect(placed("directory")).toBe(false);
    expect(durable.text()).toBe(original);
  });
});

// ─── chrome respects globals like any other segment ───────────────────────

describe("a segment row's chrome rides its row", () => {
  test("a bare-string row (`'trigger'` under the vertical root) renders as ONE line in edit mode, not four", async () => {
    const { lands, render, click } = buildEditRuntime(BASE);
    const closed = textOf(render()).split("\n");
    const toggleUrl = ownUrls(render()).find((u) =>
      effectsOf(u).some(
        (e) => lands(e, EDIT_MODE_KEY, EDIT_MODE_ARRANGE),
      ),
    )!;
    await click(toggleUrl);
    const opened = textOf(render()).split("\n");
    expect(opened.some((line) => line.includes(REMOVE_GLYPH))).toBe(true);
    // One more line than the closed bar: edit mode's own top row, with
    // `✎ done`. The chrome itself adds none.
    expect(opened.length).toBe(closed.length + 1);
  });
});

describe("edit chrome is ordinary segment data — no special-cased render path", () => {
  test("padding applies to a chrome segment exactly like a hand-authored one", () => {
    const config = parseAndValidate("<test>", BASE, ALLOWED);
    const sessionState = new SessionState();
    sessionState.take(S1, null, null);
    const clock = heldClock(new Date(0));
    const store = new VariableStore(clock);
    const registry = new SourceRegistry({ store, region: SAMPLE_REGION, defaultEmptyValue: "", sessionState });
    const compiled = registerDslConfig(config, registry, withoutCheckout(process.cwd()));
    const basePalette = getThemePalette("textual-dark"!);
    sessionState.set(S1, EDIT_MODE_KEY, EDIT_MODE_ARRANGE);
    const renderWith = (padding: number): Frame =>
      drawPayload(
        config,
        compiled,
        store,
        registry,
        { session_id: "s1", project_dir: "/tmp/proj" },
        instantAt(clock),
        { ...opts(), padding },
      ).frame;
    const padded0 = textOf(renderWith(0));
    const padded2 = textOf(renderWith(2));
    // Same content, more surrounding whitespace at padding=2 — the chrome
    // segment's `-`/`+` cells widen by the same 2×padding every other
    // segment's cells do, since applySegmentLayout pads BEFORE sizing with
    // no knowledge of which segments are "chrome".
    expect(padded2.length).toBeGreaterThan(padded0.length);
  });
});

// ─── save and cancel (brandon-menu-ia-q30.3y8) ──────────────────────────────
//
// Preview, undo, redo, cancel and save use the real click table. A draft
// changes the rendering inputs without writing the live config file.

describe("edit mode's save and cancel", () => {
  const find = (
    rt: ReturnType<typeof buildEditRuntime>,
    pick: (e: ReturnType<typeof effectsOf>[number]) => boolean,
  ): string => ownUrls(rt.render()).find((u) => effectsOf(u).some(pick))!;
  const open = async (rt: ReturnType<typeof buildEditRuntime>): Promise<void> =>
    await rt.click(
      find(rt, (e) => rt.lands(e, EDIT_MODE_KEY, EDIT_MODE_ARRANGE)),
    );
  const removeGit = async (
    rt: ReturnType<typeof buildEditRuntime>,
  ): Promise<void> =>
    await rt.click(
      ownUrls(rt.render()).find((u) => u.includes("remove%253Agit"))!,
    );
  const cancel = async (
    rt: ReturnType<typeof buildEditRuntime>,
  ): Promise<void> => await rt.click(find(rt, (e) => e.verb === "rewind"));
  const done = async (rt: ReturnType<typeof buildEditRuntime>): Promise<void> =>
    await rt.click(find(rt, (e) => e.verb === "save"));
  const topRow = (rt: ReturnType<typeof buildEditRuntime>): string =>
    textOf(rt.render()).split("\n")[0]!;

  test("the row reads ✓ done with nothing changed, and ✓ save ↩ cancel after a change", async () => {
    const rt = buildEditRuntime(BASE);
    await open(rt);
    expect(topRow(rt)).toContain("✓ done");
    expect(topRow(rt)).not.toContain("cancel");
    expect(topRow(rt)).toContain("☐ Live View");
    await removeGit(rt);
    expect(topRow(rt)).toContain("✓ save");
    expect(topRow(rt)).toContain("↩ cancel");
    // The live toggle left the bar's last row for the edit row, so the `(?)`
    // is alone after the content.
    const rows = textOf(rt.render()).split("\n");
    expect(rows.at(-1)).toContain("(?)");
    expect(rows.at(-1)).not.toContain("live");
  });

  test("cancel leaves the file byte for byte, leaves edit mode, and leaves nothing to redo", async () => {
    const rt = buildEditRuntime(BASE);
    const original = durable.text();
    await open(rt);
    await removeGit(rt);
    expect(durable.text()).toBe(original);
    await cancel(rt);
    expect(durable.text()).toBe(original);
    expect(rt.sessionState.get(S1, EDIT_MODE_KEY)).not.toBe(EDIT_MODE_ARRANGE);
    expect(rt.history.depth(S1)).toEqual({
      undo: 0,
      redo: 0,
      sinceEdit: 0,
    });
    expect(textOf(rt.render())).not.toContain("✓ done");
  });

  test("save keeps the change; the next time edit mode opens it counts from there", async () => {
    const rt = buildEditRuntime(BASE);
    const original = durable.text();
    await open(rt);
    await removeGit(rt);
    expect(durable.text()).toBe(original);
    await done(rt);
    const edited = durable.text();
    expect(edited).not.toBe(original);
    expect(rt.history.depth(S1)).toEqual({
      undo: 1,
      redo: 0,
      sinceEdit: 0,
    });
    await open(rt);
    expect(topRow(rt)).toContain("✓ done");
  });

  test("a conflicting save retains the draft and its undo step", async () => {
    const rt = buildEditRuntime(BASE);
    await open(rt);
    await removeGit(rt);
    const changed = BASE.replace("['directory', 'git']", "['gitPr', 'git']");
    durable.write(changed);
    await expect(done(rt)).rejects.toThrow(/changed while editing/);
    expect(durable.text()).toBe(changed);
    expect(topRow(rt)).toContain("✓ save");
    expect(rt.ctx.edits.depth(S1, rt.history).undo).toBe(1);
  });

  test("cancel takes back only what edit mode did, and undoing afterwards does not resurrect it", async () => {
    const rt = buildEditRuntime(BASE);
    const original = durable.text();
    // A step from before edit mode opened.
    const earlier = rt.history.begin(NO_LAYERS);
    earlier.sessionState.set(S1, "theme", "nord");
    earlier.commit();
    await open(rt);
    await removeGit(rt);
    await cancel(rt);
    expect(rt.history.depth(S1)).toEqual({
      undo: 1,
      redo: 0,
      sinceEdit: 0,
    });
    expect(rt.sessionState.get(S1, "theme")).toBe("nord");
    await CLICK_VERBS.get("undo")!("s1", rt.ctx);
    expect(rt.sessionState.get(S1, "theme")).toBeNull();
    expect(durable.text()).toBe(original);
    expect(rt.history.depth(S1)).toEqual({
      undo: 0,
      redo: 1,
      sinceEdit: 0,
    });
  });

  test("cancel records the discard and refuses when there is no transaction", async () => {
    const rt = buildEditRuntime(BASE);
    expect(() => CLICK_VERBS.get("rewind")!("s1", rt.ctx)).toThrow(
      /no transaction/,
    );
    await open(rt);
    await removeGit(rt);
    const logs: string[] = [];
    await CLICK_VERBS.get("rewind")!("s1", {
      ...rt.ctx,
      log: (_level, message) => logs.push(message),
    });
    expect(logs.join("\n")).toMatch(
      /rewind: discarded draft \(session=s1\)/,
    );
  });
});
