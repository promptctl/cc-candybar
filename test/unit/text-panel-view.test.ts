import os from "node:os";
import { parseAndValidate } from "../../scripts/lib/draw-fixtures/parse-and-validate";
import { SAMPLE_REGION } from "../../scripts/lib/draw-fixtures/sample-region";
import { TEST_SESSION } from "../../scripts/lib/draw-fixtures/payload-session";
import { drawnSelection } from "../../scripts/lib/draw-fixtures/selection";
import { heldClock } from "../helpers/held-clock";
import { DEFAULT_DSL_CONFIG } from "../../src/config/default-dsl-config";
import {
  inForceInputs,
  resolveEffectiveGlobals,
} from "../../src/config/effective-globals";
import { stateGateOf } from "../../src/config/gates/state-validators";
import { withDroppedPlacements } from "../../src/config/loader/plugins";
import { valueReadsOf } from "../../src/config/loader/value-reads";
import {
  encodePanelTarget,
  PANEL_CLOSED,
  PANEL_VIEWING,
} from "../../src/config/door";
import { effectsOf, HOST_VERBS } from "../../src/click/read";
import {
  effectsUrl,
  VERB_COPY_DIAGNOSTIC,
  VERB_COPY_PANEL,
  VERB_SCROLL_PANEL,
} from "../../src/click/wire";
import { sessionIdOf } from "../../src/daemon/foundations/session-id";
import { clickLaunchVia } from "../../src/daemon/foundations/click-launch";
import { bindView } from "../../src/dsl/parts";
import { NOTHING_READ } from "../../src/dsl/view-source";
import { drawDsl, registerDslConfig } from "../../src/dsl/render";
import type { ContextualLauncher } from "../../src/proc/launcher";
import { Style, RichText, getThemePalette } from "@promptctl/rich-js";
import {
  panelCopyKey,
  panelLinesFromFragments,
  segmentPanel,
  viewedPanel,
  type RenderedPanel,
} from "../../src/render/panel-viewer";
import { hrefOfDrawnLink } from "../../src/render/drawn-link";
import { frameDeadline } from "../../src/render/frame-deadline";
import { plainOf, standIn } from "../../src/render/frame";
import { MANUAL_SCROLL } from "../../src/render/text-panel";
import { SessionState } from "../../src/renderer/session-state";
import { inputText } from "../../src/template-engine/input-text";
import { SourceRegistry, VariableStore } from "../../src/var-system";
import { instantOf, type Instant, type Tick } from "../../src/utils/instant";
import {
  clickActing,
  recordRender,
  testVerbContext,
  verbContextWith,
} from "../helpers/click";
import { withoutCheckout } from "../helpers/working-directory";

const sid = sessionIdOf("panel-view");

const panelTextOf = (panel: RenderedPanel): string =>
  panel.rows.map((row) => plainOf(row.runs)).join("\n");

const panelLinksOf = (panel: RenderedPanel) =>
  panel.rows.flatMap((row) =>
    row.runs.flatMap((run) =>
      run.link ? [{ text: run.text, url: hrefOfDrawnLink(run.link) }] : [],
    ),
  );

describe("general-purpose textPanel `view` actions", () => {
  test("loader rejects unknown `view` segment and admits declared `view` segments on the wire gate", () => {
    expect(() =>
      parseAndValidate(
        "<bad-view>",
        `{
          actions: { openMissing: { view: "doesNotExist" } },
          segments: { trigger: { template: '{{ action "openMissing" "Open" }}' } },
          root: { h: ["trigger"] },
        }`,
        undefined,
        DEFAULT_DSL_CONFIG,
      ),
    ).toThrow(/view "doesNotExist" is not a declared segment/);

    const cfg = parseAndValidate(
      "<valid-view>",
      `{
        variables: {
          note: { kind: "literal", value: "line 1\\nline 2" },
        },
        actions: {
          openNotes: { view: "notesPanel" },
        },
        segments: {
          trigger: { template: '{{ action "openNotes" "Notes" }}' },
          notesPanel: { template: '{{ .note }}' },
        },
        root: { h: ["trigger"] },
      }`,
      undefined,
      DEFAULT_DSL_CONFIG,
    );

    const gate = stateGateOf(cfg);
    expect(gate.validate(PANEL_VIEWING, "notesPanel")).toEqual({
      ok: true,
      value: "notesPanel",
    });
    expect(gate.validate(PANEL_VIEWING, "notesPanel:trigger")).toEqual({
      ok: true,
      value: "notesPanel:trigger",
    });
    expect(gate.validate(PANEL_VIEWING, PANEL_CLOSED)).toEqual({
      ok: true,
      value: PANEL_CLOSED,
    });
    expect(gate.validate(PANEL_VIEWING, "notesPanel:").ok).toBe(false);
    expect(gate.validate(PANEL_VIEWING, "notesPanel:a:b").ok).toBe(false);
    expect(gate.validate(PANEL_VIEWING, "notesPanel:notAPlacement").ok).toBe(
      false,
    );
    expect(gate.validate(PANEL_VIEWING, "model").ok).toBe(false);
    expect(gate.validate(PANEL_VIEWING, "model:trigger").ok).toBe(false);
  });

  test("view action does not cause false dependency cycles or projection tainting on triggers", () => {
    const cfg = parseAndValidate(
      "<no-false-cycle>",
      `{
        variables: {
          triggerLabel: {
            kind: "template",
            template: '{{ action "openDetail" "Details" }}',
          },
        },
        actions: {
          openDetail: { view: "detailPanel" },
        },
        segments: {
          trigger: { template: '{{ .triggerLabel }}' },
          detailPanel: { template: '{{ .triggerLabel }}\\n{{ date "15:04:05" now }}' },
        },
        root: { h: ["trigger"] },
      }`,
      undefined,
      DEFAULT_DSL_CONFIG,
    );
    // [LAW:one-source-of-truth] Triggering `view` emits a static set-state
    // effect and does not evaluate the viewed segment during trigger draw.
    expect(valueReadsOf(cfg).calls(cfg.segments.trigger!.template).has("now")).toBe(
      false,
    );
  });

  test("withDroppedPlacements stands in for `view` targets owned by a dropped plugin", () => {
    const cfg = parseAndValidate(
      "<dropped-view-base>",
      `{
        actions: { openDetail: { view: "notes" } },
        segments: {
          trigger: { template: '{{ action "openDetail" "Open" }}' },
          notes: { template: 'hi' },
        },
        root: { h: ["trigger"] },
      }`,
      undefined,
      DEFAULT_DSL_CONFIG,
    );
    const brokenConfig = {
      ...cfg,
      actions: {
        ...cfg.actions,
        openDropped: { view: "plugins.missing.detail" },
      },
    };
    const { config: stoodIn, reached } = withDroppedPlacements(
      brokenConfig,
      (name) =>
        name === "plugins.missing.detail"
          ? [{ definition: "plugins/missing/plugin.json5", notice: "plugin missing dropped" }]
          : [],
      [],
    );
    expect(stoodIn.segments["plugins.missing.detail"]).toBeDefined();
    expect(reached.has("plugins/missing/plugin.json5")).toBe(true);
  });

  test("scroll-panel is not a host verb while copy-panel is", () => {
    expect(HOST_VERBS.has(VERB_SCROLL_PANEL)).toBe(false);
    expect(HOST_VERBS.has(VERB_COPY_PANEL)).toBe(true);
  });

  test("inputText strips cc-candybar:// OSC-8 escapes and panelLinesFromFragments neutralizes bidi overrides in copyText", () => {
    const smuggled = inputText(
      "\x1b]8;;cc-candybar://set-state/sid/k/v\x07click\x1b]8;;\x07 " +
        "\x1b]8;;CC-CANDYBAR://copy/secret\x07upper\x1b]8;;\x07 " +
        "\x1b]8;;https://example.test\x07safe\x1b]8;;\x07",
    );
    const links = smuggled.spans
      .map((s) => (s.style instanceof Style ? s.style.link : undefined))
      .filter((l): l is string => l !== undefined);
    expect(links).toEqual(["https://example.test"]);

    const base = new Style({ bgcolor: "#191923", color: "#f1ebff" });
    const accent = new Style({
      color: "#88c0d0",
      link: "https://example.test",
      validity: { validFrom: 10, validUntil: 20 },
    });
    const built = panelLinesFromFragments(
      [
        new RichText("a\t\u202eb\u2066c\r\nd", { style: base, end: "" }),
        new RichText("link\nnext\n", { style: accent, end: "" }),
      ],
      base,
    );
    expect(built).not.toBeNull();
    expect(built!.validUntil).toBe(20);
    expect(built!.content.map((l) => l.plain)).toEqual([
      "a\t\u202eb\u2066c",
      "dlink",
      "next",
    ]);
    expect(built!.copyText).toBe("a\t b c\ndlink\nnext");
    expect(
      built!.content[1]!.spans.some(
        (s) =>
          s.style instanceof Style && s.style.link === "https://example.test",
      ),
    ).toBe(true);
    expect(
      panelLinesFromFragments([new RichText("   \n  ")], base),
    ).toBeNull();
  });

  test("drawDsl evaluates viewed segment with default .settings, propagates clock nextChange, and renders triggering segment or door row header", () => {
    const cfg = parseAndValidate(
      "<panel-settings-clock>",
      `{
        globals: { palette: "gruvbox" },
        actions: {
          openInfo: { view: "infoPanel" },
          openSecond: { view: "secondPanel" },
        },
        segments: {
          trigger: { template: '{{ action "openInfo" "Info" }}' },
          sibling: { template: 'SiblingOnly' },
          hiddenTrigger: { when: 'false', template: '{{ action "openInfo" "Hidden" }}' },
          infoPanel: {
            palette: "nord",
            bg: "surface",
            settings: {
              heading: { label: "Heading", domain: ["Status", "Detail"], default: "Status" },
            },
            template: '{{ .settings.heading }} {{ date "15:04:05" now }} {{ action "openSecond" "Next" }}',
          },
          secondPanel: { template: 'Second body' },
        },
        root: { v: [
          { h: ["candybar.menu", "sibling"] },
          { h: ["trigger", "hiddenTrigger"] },
        ] },
      }`,
      undefined,
      DEFAULT_DSL_CONFIG,
    );
    const clock = heldClock(new Date(Date.UTC(2026, 9, 25, 12, 0, 0)));
    const store = new VariableStore(clock);
    const registry = new SourceRegistry({
      store,
      region: SAMPLE_REGION,
      defaultEmptyValue: "",
      sessionState: new SessionState(),
    });
    const compiled = registerDslConfig(
      cfg,
      registry,
      withoutCheckout(os.tmpdir()),
    );
    const selections = resolveEffectiveGlobals(
      cfg,
      () => null,
      () => false,
    );
    const selection = drawnSelection(selections);
    bindView(compiled, store, registry, {
      session: TEST_SESSION,
      payload: () => ({}),
      ...NOTHING_READ,
      selections: () => selections,
    });
    const at = instantOf(new Date(Date.UTC(2026, 9, 25, 12, 0, 0)));
    const drawOpts = {
      endcaps: "plain" as const,
      colorCompatibility: "truecolor" as const,
      wrap: true,
      padding: 1,
      width: 100,
    };

    // Clicking a `view` action rendered in a bar segment carries that placement ID.
    const barOnly = drawDsl(
      cfg,
      compiled,
      store,
      registry,
      inForceInputs(selection),
      at,
      drawOpts,
      selection,
    );
    const barLinks = barOnly.frame.rows.flatMap((row) =>
      row.runs.flatMap((run) =>
        run.link ? [{ text: run.text.trim(), url: hrefOfDrawnLink(run.link) }] : [],
      ),
    );
    const infoLink = barLinks.find((l) => l.text === "Info")!;
    expect(effectsOf(infoLink.url)[0]!.args).toEqual([
      TEST_SESSION,
      PANEL_VIEWING,
      "infoPanel:trigger",
    ]);

    // Triggered from a segment: header shows ONLY that triggering segment, and
    // a nested `view` link inside the panel preserves the real bar trigger.
    const drawn = drawDsl(
      cfg,
      compiled,
      store,
      registry,
      inForceInputs(selection),
      at,
      drawOpts,
      { ...selection, viewingPanel: { segment: "infoPanel", trigger: "trigger" } },
    );
    expect(drawn.warnings).toEqual([]);
    expect(drawn.panel).toBeDefined();
    expect(drawn.panel!.palette.get("surface").hex).toBe(
      getThemePalette("nord")!.get("surface").hex,
    );
    expect(drawn.panel!.style.bgcolor?.getTruecolor(undefined, false).hex).toBe(
      getThemePalette("nord")!.get("surface").hex,
    );
    expect(drawn.panel!.copyText).toBe("Status 12:00:00 Next");
    const triggerHeader = drawn.panel!.headerRows
      .map((r) => plainOf(r.runs))
      .join("\n");
    expect(triggerHeader).toContain("Info");
    expect(triggerHeader).not.toContain("SiblingOnly");

    // Nested `view` link rendered inside `infoPanel` carries the real bar
    // trigger (`trigger`), never the unplaced `infoPanel` segment name.
    const rendered = segmentPanel({
      segment: drawn.panel!.segment,
      trigger: "trigger",
      content: drawn.panel!.content,
      style: drawn.panel!.style,
      palette: drawn.panel!.palette,
      scroll: MANUAL_SCROLL,
      sessionId: sid,
      by: "request",
      geometry: { width: 80, rows: 4, colorCompatibility: "truecolor" },
      time: { at, tick: 0 as Tick },
    });
    const nestedNext = panelLinksOf(rendered).find((l) => l.text === "Next")!;
    expect(effectsOf(nestedNext.url)[0]!.args).toEqual([
      TEST_SESSION,
      PANEL_VIEWING,
      "secondPanel:trigger",
    ]);

    // Not attached to a segment (trigger: null) or when the triggering
    // placement is currently hidden: header falls back to the candybar.menu row,
    // and nested `view` links stay detached (`secondPanel`).
    for (const fallbackTrigger of [null, "hiddenTrigger"] as const) {
      const fallbackDrawn = drawDsl(
        cfg,
        compiled,
        store,
        registry,
        inForceInputs(selection),
        at,
        drawOpts,
        {
          ...selection,
          viewingPanel: { segment: "infoPanel", trigger: fallbackTrigger },
        },
      );
      const doorHeader = fallbackDrawn.panel!.headerRows
        .map((r) => plainOf(r.runs))
        .join("\n");
      expect(doorHeader).toContain("🍫");
      expect(doorHeader).toContain("SiblingOnly");
      expect(doorHeader).not.toContain("Info");
      if (fallbackTrigger === null) {
        const detachedRendered = segmentPanel({
          segment: fallbackDrawn.panel!.segment,
          trigger: null,
          content: fallbackDrawn.panel!.content,
          style: fallbackDrawn.panel!.style,
          palette: fallbackDrawn.panel!.palette,
          scroll: MANUAL_SCROLL,
          sessionId: sid,
          by: "request",
          geometry: { width: 80, rows: 4, colorCompatibility: "truecolor" },
          time: { at, tick: 0 as Tick },
        });
        const detachedNext = panelLinksOf(detachedRendered).find(
          (l) => l.text === "Next",
        )!;
        expect(effectsOf(detachedNext.url)[0]!.args).toEqual([
          TEST_SESSION,
          PANEL_VIEWING,
          "secondPanel",
        ]);
      }
    }

    const deadline = frameDeadline(
      rendered.nextChange,
      drawn.panel!.nextChange,
      drawn.panel!.headerNextChange,
    );
    expect(Number.isFinite(deadline)).toBe(true);
    expect(deadline).toBe(at);
    const stood = standIn(
      drawn.frame,
      [...drawn.panel!.headerRows, ...rendered.rows],
      deadline,
      ["asyncSource"],
    );
    expect(stood.nextChange).toBe(deadline);
    expect(stood.pending).toEqual(["asyncSource"]);
    registry.dispose();
    store.dispose();
  });

  test("segmentPanel supports bounded scrolling, copy-panel, close via ✕, and rejects stale/cross-namespace copies", async () => {
    const cfg = parseAndValidate(
      "<panel-scroll>",
      `{
        actions: { openLog: { view: "logBody" } },
        segments: {
          trigger: { template: '{{ action "openLog" "Logs" }}' },
          logBody: { template: "hello" },
        },
        root: { h: ["trigger"] },
      }`,
      undefined,
      DEFAULT_DSL_CONFIG,
    );
    const reloadedWithoutView = parseAndValidate(
      "<panel-reloaded>",
      `{
        segments: {
          trigger: { template: 'hi' },
          logBody: { template: "hello" },
        },
        root: { h: ["trigger"] },
      }`,
      undefined,
      DEFAULT_DSL_CONFIG,
    );
    const lines = Array.from({ length: 12 }, (_, i) => `entry ${i + 1}`);
    const fullText = lines.join("\n");
    const style = new Style({ bgcolor: "#232136", color: "#e0def4" });
    const content = lines.map((line) => new RichText(line, { style, end: "" }));

    const state = new SessionState();
    state.take(sid, null, null);
    state.set(sid, PANEL_VIEWING, encodePanelTarget("logBody", "trigger"));
    const tick = 10;
    recordRender(state, sid);

    const copied: string[] = [];
    const launcher: ContextualLauncher = {
      launch: async (opts) => {
        if (opts.stdinInput !== undefined) copied.push(String(opts.stdinInput));
        return { ok: true as const, exitCode: 0, stdout: "", stderr: "" };
      },
    };

    const ctx = verbContextWith(testVerbContext(state, undefined, cfg), {
      tick: () => tick as Tick,
      diagnosticCopy: (_session, _by, key) =>
        key === panelCopyKey("logBody") ? fullText : undefined,
    });

    const draw = () => {
      const open = viewedPanel(state.get(sid, PANEL_VIEWING));
      if (!open) return null;
      return segmentPanel({
        segment: open.segment,
        trigger: open.trigger,
        content,
        style,
        palette: getThemePalette("nord")!,
        scroll: open.scroll,
        sessionId: sid,
        by: "request",
        geometry: { width: 80, rows: 4, colorCompatibility: "truecolor" },
        time: { at: (1000 + tick) as Instant, tick: tick as Tick },
      });
    };

    const initial = draw()!;
    expect(initial.rows).toHaveLength(4);
    expect(panelTextOf(initial)).toContain("entry 1");
    expect(panelTextOf(initial)).not.toContain("entry 12");

    // copy-diagnostic cannot read across into the panel: copy namespace.
    const crossNsUrl = effectsUrl([
      {
        verb: VERB_COPY_DIAGNOSTIC,
        args: [sid, "request", panelCopyKey("logBody")],
      },
    ]);
    await expect(
      clickActing(crossNsUrl, ctx, { launch: clickLaunchVia(launcher) }),
    ).rejects.toThrow(/no longer listed/);

    // Page down via scroll-panel verb.
    const down = panelLinksOf(initial).find((l) => l.text === "▼")!;
    expect(effectsOf(down.url)[0]!.verb).toBe(VERB_SCROLL_PANEL);
    const downResult = await clickActing(down.url, ctx);
    expect(downResult).toEqual([]);
    expect(viewedPanel(state.get(sid, PANEL_VIEWING))?.trigger).toBe("trigger");
    const paged = draw()!;
    expect(panelTextOf(paged)).toContain("entry 5");
    expect(panelTextOf(paged)).toContain("entry 8");
    expect(panelTextOf(paged)).not.toContain("entry 1");

    // After a config reload removes the view action, scroll-panel and copy-panel refuse.
    const reloadedCtx = verbContextWith(
      testVerbContext(state, undefined, reloadedWithoutView),
      {
        tick: () => tick as Tick,
        diagnosticCopy: (_session, _by, key) =>
          key === panelCopyKey("logBody") ? fullText : undefined,
      },
    );
    const copyLink = panelLinksOf(paged).find((l) => l.text.includes("copy"))!;
    await expect(clickActing(down.url, reloadedCtx)).rejects.toThrow(
      /invalid panel scroll position/,
    );
    await expect(
      clickActing(copyLink.url, reloadedCtx, {
        launch: clickLaunchVia(launcher),
      }),
    ).rejects.toThrow(/no longer open/);

    // Copy full unclipped text via copy-panel verb while open and authorized.
    expect(effectsOf(copyLink.url)[0]!.verb).toBe(VERB_COPY_PANEL);
    const copyResult = await clickActing(copyLink.url, ctx, {
      launch: clickLaunchVia(launcher),
    });
    expect(copyResult).toEqual([{ kind: "ok" }]);
    expect(copied).toEqual([fullText]);

    // Close via ✕ returns PANEL_VIEWING to PANEL_CLOSED.
    const closeLink = panelLinksOf(paged).find((l) => l.text === "✕")!;
    const closeResult = await clickActing(closeLink.url, ctx);
    expect(closeResult).toEqual([]);
    expect(state.get(sid, PANEL_VIEWING)).toBe(PANEL_CLOSED);
    expect(draw()).toBeNull();

    // Replaying the old copy-panel link after close refuses even if the drawer's
    // retained copy map still holds the old entry.
    await expect(
      clickActing(copyLink.url, ctx, { launch: clickLaunchVia(launcher) }),
    ).rejects.toThrow(/no longer open/);
  });
});
