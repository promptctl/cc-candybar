// [LAW:verifiable-goals] brandon-segment-settings-i4n.g64 — configure mode,
// driven through the real spine: the real loader and its synthesis, the real
// render, and clicks dispatched through the real daemon verb handlers against
// the derived gates, over a real config file.
//
//   - Configuring is a level inside arranging: edit mode stays `arrange` and a
//     second key names the one placement configured. Configuring a second
//     placement replaces the first; arrange's chrome stays, so every ⚙ is
//     still there to switch with, and the body's ✕ returns to arranging.
//   - In arrange mode every placement carries a ⚙: `theme` is a setting each
//     one has (brandon-settings-menu-6c5), declared or not.
//   - Configure mode hangs one control per declared setting below that
//     placement, generated from its domain: a toggle, a word picker, a stepper.
//   - A control writes a draft: only that placement renders it, `💾 save`
//     counts it, and saving writes it INTO the placement in the config file.

import JSON5 from "json5";
import { wholeBar } from "../../src/config/view-level";
import { textOf } from "../../src/render/frame";
import type { Frame } from "../../src/render/frame";
import { linkUrls } from "../helpers/frame";
import { linksOf } from "../../src/click/read";
import { arrange, configurePlacement } from "../helpers/configure";
import { EDIT_LIVE_KEY } from "../../src/config/edit-chrome";
import { parseAndValidate } from "../../scripts/lib/draw-fixtures/parse-and-validate";
import { SessionState } from "../../src/renderer/session-state";
import { listResolvablePaletteNames } from "../../src/themes/policy";
import {
  clickUrl,
  effectsOf,
  landsAt,
  menuTriggerOf,
  CLICK_VERBS,
} from "../helpers/click";
import { buildRig } from "../helpers/rig";
import { linkClick } from "../helpers/click";
import {
  parseEffects,
  VERB_APPLY_LAYOUT_OP,
  VERB_DISPATCH,
  VERB_SAVE,
  VERB_SAVE_PRESET,
  VERB_UNDO,
} from "../../src/click/wire";
import { type VerbContext } from "../../src/renderer/verbs";
import { stateGate } from "../helpers/gates";
import {
  configureMember,
  EDIT_MODE_ARRANGE,
  EDIT_MODE_KEY,
  EDIT_CONFIGURE_KEY,
} from "../../src/config/loader/edit-mode";
import { placementSettingKey } from "../../src/config/placement-identity";
import {
  ADD_GLYPH,
  CONFIGURE_GLYPH,
  REMOVE_GLYPH,
} from "../../src/config/edit-glyphs";
import {
  placementId,
  walkNodes,
  type DslConfig,
  type SegmentNode,
} from "../../src/config/dsl-types";
import { presetRoot } from "../../src/config/presets";
import { encodeLayoutOp } from "../../src/config/layout-ops";
import { presetRootKey } from "../../src/config/loader/persist-target";
import {
  placementDrafts,
  presetSnapshot,
} from "../../src/renderer/setting-drafts";
import { DISCLOSURE_CLOSED } from "../../src/config/disclosure";
import { SETTINGS_ANCHOR, SETTINGS_OPEN } from "../../src/config/settings-menu";
import { heldClock } from "../helpers/held-clock";
import { FIXED_PLACEMENTS } from "../../src/config/door";
import { CLICK_MODE_KEY } from "../../src/config/click-mode";
import { durableConfig, type DurableConfig } from "../helpers/durable-config";
import {
  picked,
  selectionFor,
} from "../../scripts/lib/draw-fixtures/selection";
import { EDIT_NS, MENU_PAGE_NS } from "../../src/config/reserved-names";
import { SETTINGS } from "../../src/config/setting-projections";
import { sessionIdOf } from "../../src/daemon/foundations/session-id";
import { onLanded } from "../helpers/click";

const ALLOWED = new Set(listResolvablePaletteNames());
const SID = sessionIdOf("s1");

// One segment declaring a setting of each domain shape, placed twice — once
// bare, once with an id and a value of its own — beside a segment declaring
// none. The template spells every setting, so a cell's text says which values
// it renders with.
const SRC = `{
  globals: {},
  segments: {
    vcs: {
      template: '{{ if .settings.detail }}D{{ else }}d{{ end }}-{{ .settings.form }}-{{ .settings.depth }}',
      settings: {
        detail: { label: 'detail', domain: 'bool', default: false },
        form: { label: 'form', domain: ['short', 'long'], default: 'short' },
        depth: { label: 'depth', domain: { min: 1, max: 3 }, default: 2 },
      },
    },
    plain: { template: 'plain' },
  },
  root: { v: [
    { h: [
      'vcs',
      { seg: 'vcs', id: 'vcs2', settings: { form: 'long' } },
      'plain',
    ] },
  ] },
}
`;

let durable: DurableConfig;
let clock: ReturnType<typeof heldClock>;
beforeEach(() => {
  clock = heldClock(new Date(0));
  durable = durableConfig("cc-candybar-configure-", clock);
});
afterEach(() => {
  durable.dispose();
});

// `preset` is the layout the render walks — the config's own unless a test names one.
function configureBar(src: string, preset?: string) {
  const sessionState = new SessionState();
  durable.seedOrigin(sessionState, SID);
  const rig = buildRig({
    clock,
    source: src,
    sessionId: SID,
    sessionState,
    history: durable.historyFor,
    host: durable.host,
  });
  const { config } = rig;
  const drawn = () =>
    rig.draw({
      opts: { width: 200 },
      selection:
        preset === undefined
          ? undefined
          : selectionFor(config, {}, picked({ preset })),
    });
  const render = (): Frame => drawn().frame;
  // The settings the frame warns of as holding a pick they cannot hold.
  const staleSettings = (): string[] =>
    drawn().warnings.flatMap((w) => (w.kind === "stale" ? [w.setting] : []));
  // The config a click reads, re-read from the file on a reload — as the
  // daemon's render cache does.
  let current = config;
  const ctx: VerbContext = {
    ...rig.ctx,
    configFor: () => current,
  };
  onLanded(ctx, () => {
    current = parseAndValidate("<reloaded>", durable.text()!, ALLOWED);
  });
  const click = (url: string): Promise<void> => clickUrl(url, ctx);
  // A link whose click writes `value` to `key` — or, for a stepper
  // (`step-state`), steps `key` by `value`. A picker over two words writes
  // the other one behind both its arrows, so there may be more than one; they
  // are one click. A config write names its layer before the key.
  const urlWriting = (out: Frame, key: string, value: string): string => {
    const hits = new Set(
      linkUrls(out).filter((u) =>
        effectsOf(u).some((e) => {
          const at = e.verb === VERB_APPLY_LAYOUT_OP ? 2 : 1;
          return (
            (e.args[at] === key && e.args[at + 1] === value) ||
            landsAt(current, e, key, value)
          );
        }),
      ),
    );
    expect(hits.size).toBe(1);
    return [...hits][0]!;
  };
  // The ▶ of the word picker over a placement's setting: its arrows carry a
  // step and never the word they land on, which the click reads from the draft
  // when it arrives.
  const stepUrl = (out: Frame, id: string, setting: string): string => {
    const hits = linksOf(out).filter(
      (l) =>
        l.text === "▶" &&
        effectsOf(l.url).some(
          (e) =>
            e.verb === "ring-state" &&
            e.args[1]!.endsWith(`.setting.${id}.${setting}`),
        ),
    );
    expect(hits).toHaveLength(1);
    return hits[0]!.url;
  };
  const enter = async () => {
    sessionState.set(SID, SETTINGS_ANCHOR, SETTINGS_OPEN);
    await click(urlWriting(render(), EDIT_MODE_KEY, EDIT_MODE_ARRANGE));
  };
  return {
    config,
    sessionState,
    render,
    staleSettings,
    click,
    urlWriting,
    stepUrl,
    enter,
    ctx,
  };
}

// A placement's segment: `vcs2` is the second placement of `vcs`.
const segmentOf = (id: string): string => (id === "vcs2" ? "vcs" : id);
const memberOf = (id: string): string =>
  configureMember({ preset: "default", id, segment: segmentOf(id) });
const draftKey = (id: string, setting: string): string =>
  placementSettingKey({ id, segment: segmentOf(id) }, setting);

// The configure links: each writes the configure key to a placement.
const configureUrls = (out: Frame): string[] =>
  linkUrls(out).filter((u) =>
    effectsOf(u).some(
      (e) =>
        e.args[1] === EDIT_CONFIGURE_KEY && e.args[2] !== DISCLOSURE_CLOSED,
    ),
  );

function placementOf(config: DslConfig, id: string): SegmentNode {
  const node = [...walkNodes(presetRoot(config, "default").node)].find(
    (n): n is SegmentNode =>
      n.kind === "segment" && n.name === "vcs" && placementId(n) === id,
  );
  expect(node).toBeDefined();
  return node!;
}

test.each([
  [
    "candybar.save",
    { shade: "middle" },
    '"candybar.save" is not a placement id',
  ],
  ["edit.done", { shade: "middle" }, '"edit.done" is not a placement id'],
  [CLICK_MODE_KEY, { shade: "missing" }, 'sets "shade" to "missing"'],
] as const)("rejects an invalid saved look for %s", (id, settings, problem) => {
  const source = JSON.stringify({
    placements: { [id]: { [id]: settings } },
  });
  expect(() => parseAndValidate("<test>", source, ALLOWED)).toThrow(problem);
});

describe("configure mode: one placement's settings at a time", () => {
  test("arrange mode offers ⚙ on every placement — theme is a setting each one has", () => {
    durable.write(SRC);
    const rt = configureBar(SRC);
    expect(configureUrls(rt.render())).toEqual([]);
    arrange(rt.ctx, SID);
    const urls = configureUrls(rt.render());
    // Both copies of vcs, plain, and each permanent bar cell configure.
    const members = new Set(
      urls.flatMap((u) =>
        effectsOf(u)
          .filter((e) => e.args[1] === EDIT_CONFIGURE_KEY)
          .map((e) => e.args[2]),
      ),
    );
    expect(members).toEqual(
      new Set([...FIXED_PLACEMENTS, "vcs", "vcs2", "plain"].map(memberOf)),
    );
    expect(textOf(rt.render())).toContain(CONFIGURE_GLYPH);
  });

  test("arranging in a nondefault click mode keeps exactly one toggle to get back", async () => {
    durable.write(SRC);
    const rt = configureBar(SRC);
    rt.sessionState.set(SID, CLICK_MODE_KEY, "hover");
    arrange(rt.ctx, SID);
    for (const glyph of ["⌖", "⌥"]) {
      const frame = rt.render();
      const toggle = linksOf(frame).filter((link) => link.text === glyph);
      expect(toggle).toHaveLength(1);
      await rt.click(toggle[0]!.url);
    }
    const normal = textOf(rt.render());
    expect(normal).not.toMatch(/[☝⌖⌥]/u);
    expect(
      configureUrls(rt.render()).filter((url) =>
        effectsOf(url).some((e) => e.args[2] === memberOf(CLICK_MODE_KEY)),
      ),
    ).toHaveLength(1);
  });

  test("a configure visit opens with every list closed, whatever the last one left open", async () => {
    durable.write(SRC);
    const rt = configureBar(SRC);
    arrange(rt.ctx, SID);
    const enter = async (): Promise<void> =>
      await rt.click(
        configureUrls(rt.render()).find((u) =>
          effectsOf(u).some((e) => e.args[2] === memberOf("vcs")),
        )!,
      );
    // The theme picker's options: each a link writing the placement's draft.
    const themeOptions = (): number =>
      linkUrls(rt.render()).filter((u) =>
        effectsOf(u).some((e) => e.args[1] === draftKey("vcs", "theme")),
      ).length;
    await enter();
    const closed = themeOptions();
    // The control's name opens its list: the one menu trigger whose member
    // is the theme setting's own.
    const opener = linkUrls(rt.render()).find((u) =>
      /\.setting\.\w+\.theme$/.test(
        menuTriggerOf(rt.config, effectsOf(u))?.member ?? "",
      ),
    );
    await rt.click(opener!);
    expect(themeOptions()).toBeGreaterThan(closed);
    rt.ctx.sessionState.set(SID, EDIT_CONFIGURE_KEY, DISCLOSURE_CLOSED);
    await enter();
    expect(themeOptions()).toBe(closed);
  });

  test("configuring keeps arrange's chrome, shows the live bar, and hangs only that placement's controls", async () => {
    durable.write(SRC);
    const rt = configureBar(SRC);
    arrange(rt.ctx, SID);
    const arranged = rt.render();
    const [first] = configureUrls(arranged).filter((u) =>
      effectsOf(u).some((e) => e.args[2] === memberOf("vcs2")),
    );
    await rt.click(first!);
    expect(rt.ctx.edits.view.get(SID, EDIT_MODE_KEY)).toBe(EDIT_MODE_ARRANGE);
    expect(rt.ctx.edits.view.get(SID, EDIT_CONFIGURE_KEY)).toBe(
      memberOf("vcs2"),
    );
    const configuring = rt.render();
    const text = textOf(configuring);
    for (const glyph of [ADD_GLYPH, REMOVE_GLYPH, CONFIGURE_GLYPH]) {
      expect(text).toContain(glyph);
    }
    // Every cell renders its live output…
    expect(text).toContain("d-short-2");
    expect(text).toContain("d-long-2");
    expect(text).toContain("plain");
    // …and vcs2's controls, one per setting, hang below it — its own values.
    expect(text).toContain("☐ detail");
    expect(text).toContain("◀ form ▶");
    expect(text).toMatch(/◀ depth 2 ▶/);
    expect(text.match(/☐ detail|☑ detail/g)).toHaveLength(1);

    // Configuring the other placement — through the ⚙ still on the bar —
    // REPLACES this one: one key, one value.
    const [other] = configureUrls(configuring).filter((u) =>
      effectsOf(u).some((e) => e.args[2] === memberOf("vcs")),
    );
    await rt.click(other!);
    const again = textOf(rt.render());
    expect(again).toContain("◀ form ▶");
    // Its arrows step this placement's own value, not the one it replaced.
    await rt.click(rt.stepUrl(rt.render(), "vcs", "form"));
    expect(rt.ctx.edits.view.get(SID, draftKey("vcs", "form"))).toBe("long");
    expect(again.match(/☐ detail|☑ detail/g)).toHaveLength(1);
  });

  test("each generated control writes its setting's draft, and only its placement changes", async () => {
    durable.write(SRC);
    const rt = configureBar(SRC);
    configurePlacement(rt.ctx, SID, "default", "vcs2", "vcs");
    // The flag toggles, the word picker's arrow picks, the stepper steps and wraps.
    await rt.click(
      rt.urlWriting(rt.render(), draftKey("vcs2", "detail"), "true"),
    );
    await rt.click(rt.stepUrl(rt.render(), "vcs2", "form"));
    expect(rt.ctx.edits.view.get(SID, draftKey("vcs2", "form"))).toBe("short");
    await rt.click(rt.urlWriting(rt.render(), draftKey("vcs2", "depth"), "1"));
    const text = textOf(rt.render());
    expect(text).toContain("D-short-3");
    expect(text).toContain("☑ detail");
    expect(text).toContain("◀ form ▶");
    expect(text).toMatch(/◀ depth 3 ▶/);
    // The bare placement of the same segment is untouched.
    expect(text).toContain("d-short-2");
    // The stepper wraps inside its declared range, never past it.
    await rt.click(rt.urlWriting(rt.render(), draftKey("vcs2", "depth"), "1"));
    expect(textOf(rt.render())).toContain("D-short-1");
    await rt.click(rt.urlWriting(rt.render(), draftKey("vcs2", "depth"), "-1"));
    expect(textOf(rt.render())).toContain("D-short-3");
  });

  test("a control's gate is its declared domain", () => {
    durable.write(SRC);
    const rt = configureBar(SRC);
    const gate = stateGate(rt.config);
    // A range gate clamps into the declared range rather than refusing.
    expect(gate.validate(draftKey("vcs2", "depth"), "4")).toEqual({
      ok: true,
      value: "3",
    });
    expect(gate.validate(draftKey("vcs2", "form"), "medium").ok).toBe(false);
    expect(gate.validate(draftKey("vcs2", "detail"), "yes").ok).toBe(false);
    // The configure key admits closed and one member per placement — never
    // one naming no placement of this preset.
    expect(gate.validate(EDIT_CONFIGURE_KEY, memberOf("plain")).ok).toBe(true);
    expect(gate.validate(EDIT_CONFIGURE_KEY, DISCLOSURE_CLOSED).ok).toBe(true);
    expect(gate.validate(EDIT_CONFIGURE_KEY, memberOf("absent")).ok).toBe(
      false,
    );
  });

  test("the body's ✕ returns to arranging", async () => {
    durable.write(SRC);
    const rt = configureBar(SRC);
    configurePlacement(rt.ctx, SID, "default", "vcs");
    // One control per row — detail, form, depth, theme — and the body leads
    // with one ✕. It writes the configure key alone; `✎ done` closes it too,
    // as part of leaving edit mode.
    const closes = linkUrls(rt.render()).filter((u) => {
      const effects = effectsOf(u);
      return (
        effects.length === 1 &&
        effects[0]!.args[1] === EDIT_CONFIGURE_KEY &&
        effects[0]!.args[2] === DISCLOSURE_CLOSED
      );
    });
    expect(closes).toHaveLength(1);
    await rt.click(closes[0]!);
    expect(rt.ctx.edits.view.get(SID, EDIT_CONFIGURE_KEY)).toBe(
      DISCLOSURE_CLOSED,
    );
    expect(rt.ctx.edits.view.get(SID, EDIT_MODE_KEY)).toBe(EDIT_MODE_ARRANGE);
    const after = textOf(rt.render());
    expect(after).not.toContain("◀ form ▶");
    expect(after).toContain(CONFIGURE_GLYPH);
  });

  test.each([
    ["a global rule", `globals: { effect: '{{ "wheel+shimmer" }}' }`, {}],
    [
      "a session pick",
      `globals: { effect: 'pulse' }`,
      { effect: "wheel+shimmer" },
    ],
    [
      "a session pick over a rule",
      `globals: { effect: '{{ "pulse" }}' }`,
      { effect: "wheel+shimmer" },
    ],
  ])(
    "the first local toggle keeps the visible parent loops from %s",
    async (_label, globals, picks: Readonly<Record<string, string>>) => {
      const source = SRC.replace("globals: {}", globals);
      durable.write(source);
      const rt = configureBar(source);
      for (const [key, value] of Object.entries(picks))
        rt.ctx.sessionState.set(SID, key, value);
      await rt.enter();
      rt.ctx.sessionState.set(SID, EDIT_CONFIGURE_KEY, memberOf("vcs"));
      await rt.click(
        linksOf(rt.render()).find((item) => item.text === "effect")!.url,
      );
      const frame = rt.render();
      expect(textOf(frame)).toContain("☑ bar");
      expect(textOf(frame)).toContain("☑ 1 wheel");
      expect(textOf(frame)).toContain("☑ 2 shimmer");
      const key = draftKey("vcs", "effect");
      await rt.click(rt.urlWriting(frame, key, "shimmer"));
      expect(rt.ctx.edits.view.get(SID, key)).toBe("wheel");
    },
  );

  test("a placement can follow the bar, choose loops in order, undo and save", async () => {
    const source = SRC.replace("globals: {}", 'globals: { effect: "shimmer" }');
    durable.write(source);
    const rt = configureBar(source);
    await rt.enter();
    rt.ctx.sessionState.set(SID, EDIT_CONFIGURE_KEY, memberOf("vcs"));
    const open = linksOf(rt.render()).find((item) => item.text === "effect")!;
    await rt.click(open.url);
    const before = rt.render();
    expect(textOf(before)).toContain("☑ bar");
    expect(textOf(before)).toContain("☑ 1 shimmer");
    expect(textOf(before)).toContain("☐ wheel");
    const key = draftKey("vcs", "effect");
    const wheel = rt.urlWriting(before, key, "wheel");
    await rt.click(wheel);
    expect(rt.ctx.edits.view.get(SID, key)).toBe("shimmer+wheel");
    await rt.click(rt.urlWriting(rt.render(), key, "none"));
    expect(rt.ctx.edits.view.get(SID, key)).toBe("none");
    await rt.click(rt.urlWriting(rt.render(), key, "bar"));
    expect(textOf(rt.render())).toContain("☑ bar");
    await CLICK_VERBS.get(VERB_UNDO)!(SID, rt.ctx);
    expect(rt.ctx.edits.view.get(SID, key)).toBe("none");
    await CLICK_VERBS.get(VERB_UNDO)!(SID, rt.ctx);
    expect(rt.ctx.edits.view.get(SID, key)).toBe("shimmer+wheel");
    expect(durable.text()).toBe(source);
    const save = linkUrls(rt.render()).find((u) =>
      effectsOf(u).some((e) => e.verb === VERB_SAVE),
    )!;
    await rt.click(save);
    expect(durable.text()).toContain('effect: "shimmer+wheel"');
    expect(rt.ctx.edits.view.get(SID, key)).toBeNull();
  });

  test("edit mode previews the configured placement and commits its settings on Save", async () => {
    durable.write(SRC);
    const rt = configureBar(SRC);
    await rt.enter();
    rt.ctx.sessionState.set(SID, EDIT_CONFIGURE_KEY, memberOf("vcs"));
    const edit = rt.urlWriting(rt.render(), draftKey("vcs", "depth"), "1");
    await rt.click(edit);
    const drafted = rt.ctx.edits.view.get(SID, draftKey("vcs", "depth"));
    expect(drafted).toBe("3");
    expect(rt.sessionState.get(SID, draftKey("vcs", "depth"))).toBeNull();
    expect(durable.text()).toBe(SRC);
    await CLICK_VERBS.get(VERB_UNDO)!(SID, rt.ctx);
    expect(rt.ctx.edits.view.get(SID, draftKey("vcs", "depth"))).toBeNull();
    await CLICK_VERBS.get("redo")!(SID, rt.ctx);
    expect(rt.ctx.edits.view.get(SID, draftKey("vcs", "depth"))).toBe(drafted);
    const save = linkUrls(rt.render()).find((u) =>
      effectsOf(u).some((e) => e.verb === VERB_SAVE),
    );
    expect(save).toBeDefined();
    await rt.click(save!);
    expect(durable.text()).toContain(`{ seg: "vcs", settings: { depth: 3 } }`);
    expect(rt.ctx.edits.view.get(SID, draftKey("vcs", "depth"))).toBeNull();
    expect(rt.ctx.edits.view.get(SID, EDIT_MODE_KEY)).toBeNull();
  });

  test("✓ done leaves edit mode and closes the settings left open", async () => {
    durable.write(SRC);
    const rt = configureBar(SRC);
    await rt.enter();
    rt.ctx.sessionState.set(SID, EDIT_CONFIGURE_KEY, memberOf("vcs"));
    const done = linkUrls(rt.render()).find((u) =>
      effectsOf(u).some((e) => e.verb === VERB_SAVE),
    );
    await rt.click(done!);
    expect(rt.ctx.edits.view.get(SID, EDIT_MODE_KEY)).toBeNull();
    expect(rt.ctx.edits.view.get(SID, EDIT_CONFIGURE_KEY)).toBeNull();
    await rt.enter();
    expect(textOf(rt.render())).not.toContain("◀ form ▶");
  });

  test("a pick the declaration does not admit reads as no pick", () => {
    durable.write(SRC);
    const rt = configureBar(SRC);
    arrange(rt.ctx, SID);
    rt.ctx.sessionState.set(SID, EDIT_LIVE_KEY, "open");
    rt.ctx.sessionState.set(SID, draftKey("vcs2", "depth"), "9");
    rt.ctx.sessionState.set(SID, draftKey("vcs2", "form"), "medium");
    expect(textOf(rt.render())).toContain("d-long-2");
    expect(
      placementDrafts(wholeBar(rt.config), (k) =>
        rt.ctx.edits.view.get(SID, k),
      ),
    ).toEqual([]);
  });
});

describe("configure mode's drafts are saved into the placement", () => {
  test("a draft is counted until save writes it into its placement, bare or not", async () => {
    durable.write(SRC);
    const rt = configureBar(SRC);
    const drafts = () =>
      placementDrafts(wholeBar(rt.config), (k) =>
        rt.ctx.edits.view.get(SID, k),
      );
    configurePlacement(rt.ctx, SID, "default", "vcs2", "vcs");
    await rt.click(
      rt.urlWriting(rt.render(), draftKey("vcs2", "detail"), "true"),
    );
    // Writing a value back to what the file already says is no draft.
    await rt.click(rt.stepUrl(rt.render(), "vcs2", "form"));
    await rt.click(rt.stepUrl(rt.render(), "vcs2", "form"));
    configurePlacement(rt.ctx, SID, "default", "vcs");
    await rt.click(rt.urlWriting(rt.render(), draftKey("vcs", "depth"), "1"));
    expect(drafts()).toEqual([
      expect.objectContaining({
        places: [{ preset: "default", arrangedAt: null }],
        id: "vcs",
        segment: "vcs",
        setting: "depth",
        key: draftKey("vcs", "depth"),
        value: 3,
      }),
      expect.objectContaining({
        places: [{ preset: "default", arrangedAt: null }],
        id: "vcs2",
        segment: "vcs",
        setting: "detail",
        key: draftKey("vcs2", "detail"),
        value: true,
      }),
    ]);

    const logged: string[] = [];
    await CLICK_VERBS.get(VERB_SAVE)!(`${SID}/user`, {
      ...rt.ctx,
      log: (_level, message) => logged.push(message),
    });
    // The save's one event names every placement value it wrote.
    const saves = logged.filter((l) => l.startsWith("save:"));
    expect(saves).toHaveLength(1);
    expect(saves[0]).toContain("vcs:vcs.settings.depth=3");
    expect(saves[0]).toContain("vcs2:vcs.settings.detail=true");

    // Released: the session holds no pick, and follows the file again.
    expect(rt.ctx.edits.view.get(SID, draftKey("vcs", "depth"))).toBeNull();
    expect(rt.ctx.edits.view.get(SID, draftKey("vcs2", "detail"))).toBeNull();
    // The file holds each value in its own placement; the bare ref took the
    // spelling that carries values, and everything else is byte-for-byte.
    const saved = durable.text()!;
    expect(saved).toContain(`{ seg: "vcs", settings: { depth: 3 } }`);
    expect(saved).toContain(
      `{ seg: 'vcs', id: 'vcs2', settings: { form: 'long', detail: true } }`,
    );
    const reloaded = parseAndValidate("<saved>", saved, ALLOWED);
    expect(placementOf(reloaded, "vcs").settings).toEqual({ depth: 3 });
    expect(placementOf(reloaded, "vcs2").settings).toEqual({
      form: "long",
      detail: true,
    });
    const after = configureBar(saved);
    const text = textOf(after.render());
    expect(text).toContain("d-short-3");
    expect(text).toContain("D-long-2");
  });
});

describe("configure mode survives what a placement's settings do to it", () => {
  // A setting that hides its own placement: the gate reads the very value the
  // toggle writes.
  const HIDING = `{
    segments: {
      tag: {
        template: 'TAG',
        when: '{{ .settings.show }}',
        settings: { show: { label: 'show', domain: 'bool', default: true } },
      },
    },
    root: { v: [{ h: ['tag'] }] },
  }`;

  test("the placement being configured shows its controls whatever its own when says", async () => {
    durable.write(HIDING);
    const rt = configureBar(HIDING);
    configurePlacement(rt.ctx, SID, "default", "tag");
    await rt.click(
      rt.urlWriting(rt.render(), draftKey("tag", "show"), "false"),
    );
    // The control that turned it off is still there to turn it back on.
    expect(textOf(rt.render())).toContain("☐ show");
    await rt.click(rt.urlWriting(rt.render(), draftKey("tag", "show"), "true"));
    expect(textOf(rt.render())).toContain("☑ show");
    // Out of configure mode, the placement's own gate decides again.
    rt.ctx.sessionState.set(SID, draftKey("tag", "show"), "false");
    rt.ctx.sessionState.set(SID, EDIT_CONFIGURE_KEY, DISCLOSURE_CLOSED);
    expect(textOf(rt.render())).not.toContain("TAG");
  });

  test("a label is display text, however it is spelled", () => {
    const src = SRC.replace(`label: 'depth'`, `label: 'max "items" {{ x }}'`);
    durable.write(src);
    const rt = configureBar(src);
    configurePlacement(rt.ctx, SID, "default", "vcs2", "vcs");
    expect(textOf(rt.render())).toContain(`◀ max "items" {{ x }} 2 ▶`);
  });

  test("a preset named like edit mode's own state still renders its controls", () => {
    const src = SRC.replace(
      "globals: {},",
      "globals: { preset: 'mode' }, presets: { mode: { root: { v: [{ h: [{ seg: 'vcs', id: 'vcs2' }] }] } } },",
    );
    durable.write(src);
    const rt = configureBar(src, "mode");
    configurePlacement(rt.ctx, SID, "mode", "vcs2", "vcs");
    const text = textOf(rt.render());
    expect(text).toMatch(/◀ depth 2 ▶/);
    expect(text).not.toContain("⚠");
  });
});

describe("placement drafts are settings, to undo and to save as a preset", () => {
  test("a configure pick is one undo step, and an undone save restores the file", async () => {
    durable.write(SRC);
    const rt = configureBar(SRC);
    configurePlacement(rt.ctx, SID, "default", "vcs2", "vcs");
    await rt.click(
      rt.urlWriting(rt.render(), draftKey("vcs2", "detail"), "true"),
    );
    await CLICK_VERBS.get(VERB_UNDO)!(SID, rt.ctx);
    expect(rt.ctx.edits.view.get(SID, draftKey("vcs2", "detail"))).toBeNull();

    await rt.click(
      rt.urlWriting(rt.render(), draftKey("vcs2", "detail"), "true"),
    );
    await CLICK_VERBS.get(VERB_SAVE)!(`${SID}/user`, rt.ctx);
    expect(rt.ctx.edits.view.get(SID, draftKey("vcs2", "detail"))).toBeNull();
    await CLICK_VERBS.get(VERB_UNDO)!(SID, rt.ctx);
    expect(durable.text()).toBe(SRC);
    // A draft is edit mode's own state: it ended with the edit its save closed.
    expect(rt.ctx.edits.view.get(SID, draftKey("vcs2", "detail"))).toBeNull();
  });

  test("save as preset writes the placement's draft into the new preset and releases it", async () => {
    // A preset that stages its own layout, so the new preset's copy of it is
    // its own and the preset it was copied from keeps the file's value.
    const src = SRC.replace(
      "globals: {},",
      "globals: { preset: 'p' }, presets: { p: { root: { v: [{ h: [{ seg: 'vcs', id: 'vcs2', settings: { form: 'long' } }] }] } } },",
    );
    durable.write(src);
    const rt = configureBar(src, "p");
    const key = placementSettingKey({ id: "vcs2", segment: "vcs" }, "detail");
    configurePlacement(rt.ctx, SID, "p", "vcs2", "vcs");
    await rt.click(rt.urlWriting(rt.render(), key, "true"));
    await CLICK_VERBS.get(VERB_SAVE_PRESET)!(`${SID}/user`, rt.ctx);
    expect(rt.ctx.edits.view.get(SID, key)).toBeNull();
    // The edit holds the preset until its save lands it.
    await CLICK_VERBS.get(VERB_SAVE)!(`${SID}/user`, rt.ctx);
    const saved = parseAndValidate("<saved>", durable.text()!, ALLOWED);
    const settingsIn = (preset: string) =>
      [...walkNodes(presetRoot(saved, preset).node)].find(
        (n): n is SegmentNode =>
          n.kind === "segment" && placementId(n) === "vcs2",
      )?.settings;
    expect(settingsIn("custom-1")).toEqual({ form: "long", detail: true });
    expect(settingsIn("p")).toEqual({ form: "long" });
  });

  test("a pick on the bar's own cell survives save as preset, and the save writes it by address", async () => {
    durable.write(SRC);
    const rt = configureBar(SRC);
    arrange(rt.ctx, SID);
    const key = placementSettingKey(
      { id: CLICK_MODE_KEY, segment: CLICK_MODE_KEY },
      "shade",
    );
    rt.ctx.sessionState.set(SID, key, "muted");
    await CLICK_VERBS.get(VERB_SAVE_PRESET)!(`${SID}/user`, rt.ctx);
    await CLICK_VERBS.get(VERB_SAVE)!(`${SID}/user`, rt.ctx);
    const saved = JSON5.parse(durable.text()!);
    expect(saved.placements).toEqual({
      [CLICK_MODE_KEY]: { [CLICK_MODE_KEY]: { shade: "muted" } },
    });
    expect(rt.ctx.edits.view.get(SID, key)).toBeNull();
  });

  test("a save onto a placement the file also addresses moves the value onto the node, and the file still loads", async () => {
    const src = SRC.replace(
      "globals: {},",
      "globals: {}, placements: { vcs2: { vcs: { depth: 3 } } },",
    );
    durable.write(src);
    const rt = configureBar(src);
    arrange(rt.ctx, SID);
    rt.ctx.sessionState.set(SID, draftKey("vcs2", "depth"), "1");
    await CLICK_VERBS.get(VERB_SAVE)!(`${SID}/user`, rt.ctx);
    const saved = JSON5.parse(durable.text()!);
    expect(saved.placements).toBeUndefined();
    expect(saved.root.v[0].h[1].settings).toEqual({ form: "long", depth: 1 });
    const loaded = parseAndValidate("<saved>", durable.text()!, ALLOWED);
    expect(placementOf(loaded, "vcs2").settings).toEqual({
      form: "long",
      depth: 1,
    });
  });

  // The layout a preset shares with others — the file's own `root`, as one
  // tree or by named row — is copied into the new preset before a value lands
  // in it, so saving as a preset changes no other preset.
  test.each([
    ["a whole-tree root", SRC],
    [
      "a root of named rows",
      SRC.replace("root: { v: [", "root: { rows: { main: ").replace(
        /\] \},\n  \] \},\n\}/,
        "] },\n  } },\n}",
      ),
    ],
  ])(
    "save as preset from %s leaves the preset it copied untouched",
    async (_label, src) => {
      durable.write(src);
      const rt = configureBar(src);
      configurePlacement(rt.ctx, SID, "default", "vcs2", "vcs");
      await rt.click(
        rt.urlWriting(rt.render(), draftKey("vcs2", "detail"), "true"),
      );
      await CLICK_VERBS.get(VERB_SAVE_PRESET)!(`${SID}/user`, rt.ctx);
      await CLICK_VERBS.get(VERB_SAVE)!(`${SID}/user`, rt.ctx);
      const saved = parseAndValidate("<saved>", durable.text()!, ALLOWED);
      const settingsIn = (preset: string) =>
        [...walkNodes(presetRoot(saved, preset).node)].find(
          (n): n is SegmentNode =>
            n.kind === "segment" && placementId(n) === "vcs2",
        )?.settings;
      expect(settingsIn("custom-1")).toEqual({ form: "long", detail: true });
      expect(settingsIn("default")).toEqual({ form: "long" });
    },
  );

  test("a removed placement's draft stays with its id, which nothing else takes", async () => {
    durable.write(SRC);
    const rt = configureBar(SRC);
    configurePlacement(rt.ctx, SID, "default", "vcs");
    await rt.click(
      rt.urlWriting(rt.render(), draftKey("vcs", "detail"), "true"),
    );
    arrange(rt.ctx, SID);
    const remove = rt.urlWriting(
      rt.render(),
      presetRootKey("default"),
      encodeLayoutOp({ op: "remove", target: "vcs" }),
    );
    await rt.click(remove);
    // An inserted placement takes a fresh id, so no later placement reads it.
    expect(rt.ctx.edits.view.get(SID, draftKey("vcs", "detail"))).toBe("true");
    // One click, one step: its undo brings the placement back, its draft on it.
    await CLICK_VERBS.get(VERB_UNDO)!(SID, rt.ctx);
    expect(durable.text()).toBe(SRC);
    expect(rt.ctx.edits.view.get(SID, draftKey("vcs", "detail"))).toBe("true");
  });

  test.each([
    ["a placement this tree does not hold", "default", "gone"],
    ["another preset's placement", "other", "vcs"],
  ])(
    "a configure key naming %s leaves the names view",
    (_label, preset, id) => {
      durable.write(SRC);
      const rt = configureBar(SRC);
      configurePlacement(rt.ctx, SID, preset, id);
      const text = textOf(rt.render());
      expect(text).toContain("vcs2");
      expect(text).not.toContain("d-short-2");
    },
  );

  test("Done closes the configured placement", async () => {
    durable.write(SRC);
    const rt = configureBar(SRC);
    await rt.enter();
    rt.ctx.sessionState.set(SID, EDIT_CONFIGURE_KEY, memberOf("vcs2"));
    const done = linkUrls(rt.render()).find((url) =>
      effectsOf(url).some((effect) => effect.verb === VERB_SAVE),
    );
    await rt.click(done!);
    expect(rt.ctx.edits.view.get(SID, EDIT_CONFIGURE_KEY)).toBeNull();
    expect(rt.ctx.edits.view.get(SID, EDIT_MODE_KEY)).toBeNull();
  });

  test("an enclosing row's gate does not hide the placement being configured", () => {
    const src = SRC.replace(
      "  root: { v: [\n    { h: [",
      "  root: { v: [\n    { when: '{{ eq 1 2 }}', h: [",
    );
    expect(src).not.toBe(SRC);
    durable.write(src);
    const rt = configureBar(src);
    expect(textOf(rt.render())).not.toContain("d-long-2");
    configurePlacement(rt.ctx, SID, "default", "vcs2", "vcs");
    expect(textOf(rt.render())).toContain("◀ form ▶");
  });

  test("a preset whose name leads with a digit renders its stepper", () => {
    const src = SRC.replace(
      "globals: {},",
      "globals: {}, presets: { '2col': {} },",
    );
    durable.write(src);
    const rt = configureBar(src, "2col");
    configurePlacement(rt.ctx, SID, "2col", "vcs2", "vcs");
    const text = textOf(rt.render());
    expect(text).toMatch(/◀ depth 2 ▶/);
    expect(text).not.toContain("⚠");
  });

  // A pick is held by its address, one value on whichever preset places it:
  // the bar in force decides whether it is a draft.
  describe("a pick held by its address", () => {
    const src = SRC.replace(
      "globals: {},",
      "globals: {}, presets: { b: {}, c: { root: { h: ['plain'] } } },",
    );
    const rig = () => {
      durable.write(src);
      const rt = configureBar(src, "b");
      arrange(rt.ctx, SID);
      rt.ctx.sessionState.set(SID, draftKey("vcs2", "depth"), "1");
      const under = (preset: string) => (k: string) =>
        k === SETTINGS.preset.sessionKey
          ? preset
          : rt.ctx.edits.view.get(SID, k);
      return { rt, under };
    };

    test("is a draft in every preset placing it, whichever preset the session is in", () => {
      const { rt, under } = rig();
      const drafted = (preset: string) =>
        placementDrafts(wholeBar(rt.config), under(preset)).map((d) => [
          d.key,
          d.places.map((p) => p.preset),
        ]);
      const everywhere = [[draftKey("vcs2", "depth"), ["default", "b"]]];
      expect(drafted("default")).toEqual(everywhere);
      expect(drafted("c")).toEqual(everywhere);
      expect(
        presetSnapshot(wholeBar(rt.config), under("c")).placements,
      ).toEqual([]);
    });

    test("is written by a save from a preset that does not place it, and released", async () => {
      const { rt } = rig();
      rt.ctx.sessionState.set(SID, SETTINGS.preset.sessionKey, "c");
      await CLICK_VERBS.get(VERB_SAVE)!(`${SID}/user`, rt.ctx);
      expect(rt.ctx.edits.view.get(SID, draftKey("vcs2", "depth"))).toBeNull();
      const saved = JSON5.parse(durable.text()!);
      expect(saved.globals).toEqual({ preset: "c" });
      expect(saved.root.v[0].h[1]).toEqual({
        seg: "vcs",
        id: "vcs2",
        settings: { form: "long", depth: 1 },
      });
    });
  });

  // Two presets of one file each place the address with values of their own:
  // the pick is one value across both, so a save writes it on both, and
  // neither draws another once it is released.
  test("a save writes an address's pick on every preset's placement of it", async () => {
    const src = SRC.replace(
      "globals: {},",
      `globals: {}, presets: {
        a: { root: { h: [{ seg: 'vcs', id: 'vcs2', settings: { depth: 3 } }] } },
        b: { root: { h: [{ seg: 'vcs', id: 'vcs2', settings: { depth: 1 } }] } },
      },`,
    );
    durable.write(src);
    const rt = configureBar(src, "a");
    arrange(rt.ctx, SID);
    rt.ctx.sessionState.set(SID, draftKey("vcs2", "depth"), "2");
    await CLICK_VERBS.get(VERB_SAVE)!(`${SID}/user`, rt.ctx);
    const saved = JSON5.parse(durable.text()!);
    expect(saved.presets.a.root.h[0].settings).toEqual({ depth: 2 });
    expect(saved.presets.b.root.h[0].settings).toEqual({ depth: 2 });
    expect(rt.ctx.edits.view.get(SID, draftKey("vcs2", "depth"))).toBeNull();
  });

  // A placement's pick is an edit's own, so a stale one exists only inside an
  // open edit (a domain that shrank under a draft); nothing on disk holds one.
  test("a stale draft draws what lies beneath it under one ⚠, and a step moves from what the bar shows", async () => {
    const src = SRC.replace("globals: {},", "globals: {}, presets: { b: {} },");
    durable.write(src);
    const rt = configureBar(src);
    arrange(rt.ctx, SID);
    configurePlacement(rt.ctx, SID, "default", "vcs2", "vcs");
    const depth = draftKey("vcs2", "depth");
    rt.ctx.sessionState.set(SID, depth, "9");
    rt.ctx.sessionState.set(SID, draftKey("vcs2", "form"), "wide");
    const bar = textOf(rt.render());
    expect(bar).toContain("d-long-2");
    expect(rt.staleSettings()).toHaveLength(2);
    await rt.click(rt.urlWriting(rt.render(), depth, "1"));
    expect(textOf(rt.render())).toContain("d-long-3");
    expect(rt.staleSettings()).toHaveLength(1);
  });

  test("configure mode names its preset: another preset's placement of the id stays closed", () => {
    const src = SRC.replace("globals: {},", "globals: {}, presets: { b: {} },");
    durable.write(src);
    const rt = configureBar(src, "b");
    configurePlacement(rt.ctx, SID, "default", "vcs2", "vcs");
    expect(textOf(rt.render())).not.toContain("form:");
    configurePlacement(rt.ctx, SID, "b", "vcs2", "vcs");
    expect(textOf(rt.render())).toContain("◀ form ▶");
  });
});
