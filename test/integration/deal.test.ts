import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import {
  startBar,
  linksOf,
  type BarSession,
} from "../../scripts/lib/drive-bar";
import {
  configureMember,
  EDIT_CONFIGURE_KEY,
} from "../../src/config/loader/edit-mode";
import { PLACEMENT_LOOK_SETTINGS } from "../../src/config/dsl-types";
import { FIXED_PLACEMENTS } from "../../src/config/door";
import { DOOR_GLYPH } from "../../src/config/glyph-library";
import { picksOf, readSessionConfig } from "../../src/config/session-config";
import { BUNDLED_DEAL_SCOPE } from "../../src/config/settings-menu";
import { listResolvablePaletteNames } from "../../src/themes/policy";
import { textOf, type Frame } from "../../src/render/frame";
import { prepareIsolatedDaemonEnv } from "../helpers/spawn-isolated-daemon";
import {
  click,
  clickAnswer,
  frameRequest,
  renderBody,
  linkTo,
} from "../helpers/daemon-e2e";
import { testDir } from "../helpers/test-end";
import { sessionsDir } from "../../src/daemon/paths";
import { hostOf } from "../../scripts/lib/host";
import { SESSION_FILES } from "../../src/daemon/foundations/session-files";
import { renderRequestOf } from "../../scripts/lib/daemon/requests";
import { PROTOCOL_VERSION } from "../../src/daemon/foundations/protocol";
import { frameOf, replyOf } from "../helpers/in-worker-daemon";
import { inProcessRenderer } from "../../src/in-process-renderer";
import { startDaemon, startHeldBarDaemon } from "../helpers/in-worker-daemon";
import { WORKER_SHELL } from "../helpers/session-environment";
import { effectsOf } from "../helpers/click";
import { placementSettingKey } from "../../src/config/placement-identity";
import { parseAndValidate } from "../../scripts/lib/draw-fixtures/parse-and-validate";
import { dealSettings } from "../../src/renderer/deal-settings";
import { tickFromMilliseconds } from "../../src/utils/instant";
import { heldClock } from "../helpers/held-clock";
import { reportingClock } from "../../src/daemon/task-throws";

const dealClock = () =>
  heldClock(new Date("2026-01-01T00:00:00Z"), reportingClock);

jest.setTimeout(60_000);

test("deal and reset in Look and Arrange, then save a refined look", async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "ccb-deal-"));
  const file = path.join(dir, "config.json5");
  const globals = BUNDLED_DEAL_SCOPE.globals;
  const fields = PLACEMENT_LOOK_SETTINGS;
  const leftEndcap = fields.indexOf("leftEndcap");
  const cell = fields.map((key) => `{{ .settings.${key} }}`).join("/");
  const globalValues = globals
    .map((key) => `{{ .${key}.effective }}`)
    .join("/");
  const resetLook = "↺ reset look";
  fs.writeFileSync(
    file,
    JSON.stringify({
      styles: { vapor: { hueShift: 30 } },
      globals: { palette: '{{ "nord" }}', style: '{{ "vapor" }}' },
      actions: {
        undoLook: { undo: true },
        redoLook: { redo: true },
        badDeal: { deal: { globals: ["shade", "missing"] } },
        pickPadding: { set: "padding", to: "4" },
      },
      segments: {
        a: { template: "A=[" + cell + "]" },
        b: {
          template:
            "B=[" +
            cell +
            "] G=[" +
            globalValues +
            "] P=[{{ .padding.effective }}]" +
            ' {{ action "pickPadding" "PAD" }}' +
            ' {{ action "undoLook" "UNDO" }} {{ action "redoLook" "REDO" }} {{ action "badDeal" "BAD" }}',
        },
      },
      root: { h: ["a", "b"] },
    }),
  );
  const bar = await startBar(
    {
      config: file,
      cwd: dir,
      width: 260,
      rows: 80,
      ssh: false,
      shell: WORKER_SHELL,
    },
    startHeldBarDaemon(dealClock),
  );
  function lookOf(frame: Frame) {
    const values = (name: string) => {
      const match = textOf(frame)
        .split(name + "=[")[1]
        ?.split("]")[0];
      if (!match) throw Error("missing " + name + " in " + textOf(frame));
      return match.split("/");
    };
    return { a: values("A"), b: values("B"), globals: values("G") };
  }
  async function arrange(session: BarSession) {
    if (!linksOf(await session.render()).some((l) => l.text === "✎ arrange"))
      await session.click(DOOR_GLYPH);
    expect((await session.click("✎ arrange")).refused).toBeNull();
  }
  async function refine(
    session: BarSession,
    replacement: string,
    field: "leftEndcap" | "seam" = "leftEndcap",
  ) {
    const placement = { preset: "default", id: "a", segment: "a" };
    const member = configureMember(placement);
    const configure = linksOf(await session.render()).find(
      ({ text, url }) =>
        text === "🔧" &&
        effectsOf(url).some(
          ({ args }) => args[1] === EDIT_CONFIGURE_KEY && args[2] === member,
        ),
    );
    if (!configure) throw new Error("Missing wrench for placement a");
    const wrench = await session.follow(configure.url);
    const picker = linksOf(wrench.rendered).find((l) =>
      l.text.includes(field === "seam" ? "outgoing seam" : "left endcap"),
    )!;
    const choices = await session.follow(picker.url);
    const key = placementSettingKey(placement, field);
    const option = linksOf(choices.rendered).find((l) =>
      effectsOf(l.url).some(
        (e) => e.args[1] === key && e.args[2] === replacement,
      ),
    )!;
    expect((await session.follow(option.url)).refused).toBeNull();
  }
  try {
    const initial = lookOf(await bar.render());
    expect(initial.globals.slice(0, 2)).toEqual(["nord", "vapor"]);
    expect((await bar.click("PAD")).refused).toBeNull();
    const door = await bar.click(DOOR_GLYPH);
    const lookTab = linksOf(door.rendered).find((l) =>
      l.text.startsWith("🎨 look"),
    )!;
    const opened = await bar.follow(lookTab.url);
    const link = linksOf(opened.rendered).find((l) => l.text === "🎰 deal")!;
    const [effect] = effectsOf(link.url);
    expect(effect).toMatchObject({ verb: "ring-state" });
    expect(effect!.args.slice(4, 8)).toEqual(["nord", "[]", "vapor", "[]"]);
    const first = await bar.click("🎰 deal");
    expect(first.refused).toBeNull();
    const dealt = lookOf(first.rendered);
    for (const k of ["a", "b", "globals"] as const) {
      expect(dealt[k]).toHaveLength(
        k === "globals" ? globals.length : fields.length,
      );
      for (const [i, value] of dealt[k].entries()) {
        expect(value).not.toBe("");
        expect(value).not.toBe(initial[k][i]);
      }
    }
    expect((await bar.click("BAD")).refused).toContain("missing");
    expect(lookOf((await bar.click("UNDO")).rendered)).toEqual(initial);
    expect(lookOf((await bar.click("REDO")).rendered)).toEqual(dealt);
    const reset = await bar.click(resetLook);
    expect(reset.refused).toBeNull();
    expect(lookOf(reset.rendered)).toEqual(initial);
    expect(textOf(reset.rendered)).toContain("P=[4]");
    expect(lookOf((await bar.click("UNDO")).rendered)).toEqual(dealt);

    await arrange(bar);
    expect((await bar.click("☐ Live View")).refused).toBeNull();
    const arrangeDeal = await bar.click("🎰 deal");
    expect(arrangeDeal.refused).toBeNull();
    const arrangeReset = await bar.click(resetLook);
    expect(arrangeReset.refused).toBeNull();
    expect(lookOf(arrangeReset.rendered)).toEqual(initial);
    expect(textOf(arrangeReset.rendered)).toContain("P=[4]");
    expect(lookOf((await bar.click("↶")).rendered)).toEqual(
      lookOf(arrangeDeal.rendered),
    );
    expect(lookOf((await bar.click("↷")).rendered)).toEqual(initial);
    expect(lookOf(await bar.session("before-save").render())).toEqual(initial);
    expect(lookOf((await bar.click("↩ cancel")).rendered)).toEqual(dealt);

    await arrange(bar);
    const replacement = dealt.a[leftEndcap] === "prism" ? "capsule" : "prism";
    await refine(bar, replacement);
    const refined = { ...dealt, a: [...dealt.a] };
    refined.a[leftEndcap] = replacement;
    expect(lookOf((await bar.click("✓ save")).rendered)).toEqual(refined);

    await bar.restart();
    const fresh = bar.session("fresh-look");
    expect(lookOf(await fresh.render())).toEqual(refined);
    await arrange(fresh);
    await refine(fresh, dealt.a[leftEndcap]!);
    expect(lookOf((await fresh.click("✓ save")).rendered)).toEqual(dealt);
    await arrange(fresh);
    expect((await fresh.click("🎰 deal")).refused).toBeNull();
    const saved = await fresh.click("✓ save");
    expect(saved.refused).toBeNull();
    const stagedLook = lookOf(saved.rendered);
    expect(stagedLook.a[leftEndcap]).not.toBe(dealt.a[leftEndcap]);
    expect(lookOf(await bar.session("saved-draft").render())).toEqual(
      stagedLook,
    );

    const seam = fields.indexOf("seam");
    const replacementSeam = stagedLook.a[seam] === "prism" ? "flame" : "prism";
    await arrange(fresh);
    await refine(fresh, replacementSeam, "seam");
    const rejoined = { ...stagedLook, a: [...stagedLook.a] };
    rejoined.a[seam] = replacementSeam;
    const savedSeam = await fresh.click("✓ save");
    expect(savedSeam.refused).toBeNull();
    expect(lookOf(savedSeam.rendered)).toEqual(rejoined);
    const savedLook = bar.session("saved-seam");
    expect(lookOf(await savedLook.render())).toEqual(rejoined);
    await arrange(savedLook);
    expect((await savedLook.click("☐ Live View")).refused).toBeNull();
    const restored = await savedLook.click(resetLook);
    expect(restored.refused).toBeNull();
    expect(lookOf(restored.rendered)).toMatchObject({
      a: initial.a,
      b: initial.b,
    });
    expect(lookOf((await savedLook.click("↶")).rendered)).toEqual(rejoined);
    expect((await savedLook.click("↷")).refused).toBeNull();
    expect((await savedLook.click("✓ save")).refused).toBeNull();
    expect(lookOf(await bar.session("after-reset").render())).toEqual(
      lookOf(restored.rendered),
    );
  } finally {
    await bar.stop();
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test("Deal and Reset Look keep the session renderer on web, even with a saved look", async () => {
  const { env } = prepareIsolatedDaemonEnv("ccb-reset-look");
  const root = testDir("ccb-reset-look-");
  const sid = "saved-look";
  const file = path.join(root, "config.json5");
  fs.writeFileSync(
    file,
    JSON.stringify({
      globals: { palette: "nord" },
      placements: { a: { a: { theme: "cyberpunk", leftEndcap: "prism" } } },
      segments: {
        a: {
          template:
            '{{ .theme.effective }}/{{ .settings.theme }}/{{ .settings.leftEndcap }} {{ action "reset" "RESET" }} {{ action "mix" "MIX" }}',
        },
      },
      actions: { reset: { revert: "look" }, mix: { deal: BUNDLED_DEAL_SCOPE } },
      root: "a",
    }),
  );
  const sessionFile = path.join(
    sessionsDir(hostOf(env)),
    sid,
    SESSION_FILES.config,
  );
  fs.mkdirSync(path.dirname(sessionFile), { recursive: true });
  fs.writeFileSync(
    sessionFile,
    JSON.stringify({ globals: { renderer: "web" } }),
  );
  const daemon = startDaemon(env, { clock: dealClock() });
  const draw = () =>
    frameRequest(
      daemon,
      renderBody(sid, root, {}, ["cc-candybar", "--config", file]),
    );
  try {
    const before = await draw();
    expect(textOf(before)).toContain("nord/cyberpunk/prism");
    await click(daemon, linkTo(before, "RESET"));
    const restored = await draw();
    expect(textOf(restored)).toContain("tokyo-night/bar/bar");
    const renderer = () =>
      picksOf(readSessionConfig(fs.readFileSync(sessionFile, "utf8"))).get(
        "renderer",
      );
    expect(renderer()).toBe("web");
    await click(daemon, linkTo(restored, "MIX"));
    expect(textOf(await draw())).not.toContain("tokyo-night/bar/bar");
    expect(renderer()).toBe("web");
  } finally {
    await daemon.stop();
  }
});

test("a dealt setting uses its active preset, full placement identity and host receipt", () => {
  const config = parseAndValidate(
    "<test>",
    JSON.stringify({
      segments: { a: { template: "A" }, b: { template: "B" } },
      root: { h: ["b"] },
      presets: {
        concert: { root: { h: ["a", { seg: "b", when: "{{ eq 1 2 }}" }] } },
      },
    }),
  );
  const pick = (key: string) => (key === "preset" ? "concert" : null);
  const at = tickFromMilliseconds(33152);
  const scope = { globals: ["shade"], placements: ["rightEndcap"] };
  const writes = dealSettings(config, scope, pick, at, ["", "[]"]);
  expect(writes.map((w) => w.key)).toEqual([
    "shade",
    ...[...FIXED_PLACEMENTS, "a", "b"].map((id) =>
      placementSettingKey({ id, segment: id }, "rightEndcap"),
    ),
  ]);
  expect(dealSettings(config, scope, pick, at, ["", "[]"])).toEqual(writes);
  expect(
    dealSettings(config, { placements: ["rightEndcap"] }, pick, at, []),
  ).toEqual(writes.slice(1));
  // A signed frame's rule result is a fallback. Once a live pick exists,
  // clicking the old link draws from that pick, just as an option ring does.
  const themeScope = { globals: ["theme"] };
  const fromPick = (key: string) => (key === "theme" ? "dracula" : null);
  expect(
    dealSettings(config, themeScope, fromPick, at, ["nord", "[]"]),
  ).toEqual(dealSettings(config, themeScope, fromPick, at, ["", "[]"]));
  const outcomes = new Set(
    [0, 1, 2, 3, 4, 5, 6, 7].map((i) =>
      JSON.stringify(
        dealSettings(config, scope, pick, tickFromMilliseconds(1000 + i), [
          "",
          "[]",
        ]),
      ),
    ),
  );
  expect(outcomes.size).toBeGreaterThan(1);
});

test.each(["while themes are available", "after themes repeat"] as const)(
  "a bundled deal gives placements different body looks %s",
  (mode) => {
    const themeCount = listResolvablePaletteNames().length;
    const ids =
      mode === "while themes are available"
        ? ["a", "b", "c"]
        : Array.from({ length: themeCount + 1 }, (_, index) => `part${index}`);
    const segments = Object.fromEntries(
      ids.map((id) => [id, { template: id }]),
    );
    const deal = (order: readonly string[]) => {
      const config = parseAndValidate(
        "<test>",
        JSON.stringify({ segments, root: { h: order } }),
      );
      const writes = dealSettings(
        config,
        BUNDLED_DEAL_SCOPE,
        () => null,
        // Independent draws give b and c identical bodies at this receipt.
        tickFromMilliseconds(6879),
        BUNDLED_DEAL_SCOPE.globals.flatMap(() => ["", "[]"]),
      );
      return new Map(writes.map(({ key, value }) => [key, value]));
    };
    const dealt = deal(ids);
    const bodyLooks = [...FIXED_PLACEMENTS, ...ids].map((id) =>
      ["theme", "paletteStyle", "variation", "shade"].map((setting) =>
        dealt.get(placementSettingKey({ id, segment: id }, setting)),
      ),
    );
    expect(bodyLooks.flat()).not.toContain(undefined);
    expect(new Set(bodyLooks.map(([theme]) => theme)).size).toBe(
      Math.min(themeCount, bodyLooks.length),
    );
    expect(new Set(bodyLooks.map((look) => JSON.stringify(look))).size).toBe(
      bodyLooks.length,
    );
    expect(deal([...ids].reverse())).toEqual(dealt);
  },
);

test("a first deal can land bare placements on different choices in a two-style catalogue", () => {
  const ids = ["a", "b", "c", "git", "clock", "model", "extra"];
  const config = parseAndValidate(
    "<test>",
    JSON.stringify({
      segments: Object.fromEntries(ids.map((id) => [id, { template: id }])),
      root: { h: ids },
      styles: { warm: { hueShift: 10 } },
    }),
  );
  const writes = dealSettings(
    config,
    { placements: ["paletteStyle"] },
    () => null,
    tickFromMilliseconds(100_000),
    [],
  );
  expect(writes).toHaveLength(ids.length + FIXED_PLACEMENTS.length);
  expect(new Set(writes.map((write) => write.value))).toEqual(
    new Set(["none", "warm"]),
  );
});

test("a signed deal keeps the drawn scope and the renderer choices offered in its frame", async () => {
  const { env } = prepareIsolatedDaemonEnv("ccb-scoped-deal");
  const root = testDir("ccb-deal-scope-");
  const sid = "scoped-deal";
  const daemon = startDaemon(env, { clock: dealClock() });
  const draw = (file: string) =>
    frameRequest(
      daemon,
      renderBody(sid, root, { termCols: 180 }, [
        "cc-candybar",
        "--config-only",
        file,
      ]),
    );
  const source = (globals: string[], placements?: string[]) =>
    JSON.stringify({
      actions: { shuffle: { deal: { globals, placements } } },
      segments: {
        a: {
          template:
            'R={{ .renderer.effective }} A={{ .settings.leftEndcap }} {{ action "shuffle" "DEAL" }}',
        },
      },
      root: "a",
    });
  const a = path.join(root, "one.json5"),
    b = path.join(root, "two.json5");
  fs.writeFileSync(a, source(["renderer"]));
  fs.writeFileSync(b, source(["renderer"], ["leftEndcap"]));
  try {
    const original = linkTo(await draw(a), "DEAL");
    const blocked = JSON.parse(effectsOf(original)[0]!.args.at(-1)!);
    expect(blocked.sort()).toEqual(["juiced", "tmux", "web"]);
    await click(daemon, original);
    expect(textOf(await draw(a))).toContain("R=native A=bar");
    const current = linkTo(await draw(b), "DEAL");
    expect(current).not.toBe(original);
    const refused = await clickAnswer(daemon, original);
    expect(refused).toMatchObject({ ok: false });
    expect(JSON.stringify(refused)).toContain(
      "no longer declares the drawn scope",
    );
    expect(textOf(await draw(b))).toContain("R=native A=bar");
    await click(daemon, current);
    expect(textOf(await draw(b))).not.toContain("A=bar");
  } finally {
    await daemon.stop();
  }
});

test("a preset switch between choosing placements and host publication refuses the whole deal", async () => {
  const { env } = prepareIsolatedDaemonEnv("ccb-deal-conflict");
  const root = testDir("ccb-deal-race-");
  const sid = "racing-deal";
  const file = path.join(root, "config.json5");
  fs.writeFileSync(
    file,
    JSON.stringify({
      actions: {
        shuffle: { deal: { globals: ["shade"], placements: ["rightEndcap"] } },
      },
      segments: { a: { template: '{{ action "shuffle" "DEAL" }}' } },
      presets: { other: { root: "a" } },
      root: "a",
    }),
  );
  const sessionFile = path.join(
    sessionsDir(hostOf(env)),
    sid,
    SESSION_FILES.config,
  );
  fs.mkdirSync(path.dirname(sessionFile), { recursive: true });
  const switched = JSON.stringify({ globals: { preset: "other" } });
  const daemon = startDaemon(env, {
    clock: dealClock(),
    renderer: inProcessRenderer((renderer) => ({
      async answer(input) {
        const output = await renderer.answer(input);
        if (
          input.event.kind === "click" &&
          output.effects.some((e) => e.kind === "settings-commit")
        )
          fs.writeFileSync(sessionFile, switched);
        return output;
      },
    })),
  });
  try {
    const frame = await frameRequest(
      daemon,
      renderBody(sid, root, {}, ["cc-candybar", "--config", file]),
    );
    const refused = await clickAnswer(daemon, linkTo(frame, "DEAL"));
    expect(refused).toMatchObject({ ok: false });
    expect(JSON.stringify(refused)).toMatch(
      /preset.*changed since it was read/,
    );
    expect(fs.readFileSync(sessionFile, "utf8")).toBe(switched);
  } finally {
    await daemon.stop();
  }
});

test("a concurrent change to a reselected renderer refuses the whole deal", async () => {
  const { env } = prepareIsolatedDaemonEnv("ccb-reselected");
  const root = testDir("ccb-reselected-");
  const sid = "native-only";
  const file = path.join(root, "config.json5");
  fs.writeFileSync(
    file,
    JSON.stringify({
      globals: { renderer: "native", shade: "middle", nativeTransitions: true },
      actions: {
        spin: { deal: { globals: ["renderer", "shade"] }, animate: "reel" },
      },
      segments: { row: { template: '{{ action "spin" "SPIN" }}' } },
      root: "row",
    }),
  );
  const sessionFile = path.join(
    sessionsDir(hostOf(env)),
    sid,
    SESSION_FILES.config,
  );
  fs.mkdirSync(path.dirname(sessionFile), { recursive: true });
  const concurrent = JSON.stringify({
    globals: { renderer: "tmux" },
  });
  const clock = dealClock();
  const { daemon, stop } = startDaemon(env, {
    clock,
    renderer: inProcessRenderer((renderer) => ({
      async answer(input) {
        const output = await renderer.answer(input);
        if (
          input.event.kind === "click" &&
          output.effects.some((e) => e.kind === "settings-commit")
        )
          fs.writeFileSync(sessionFile, concurrent);
        return output;
      },
    })),
  });
  try {
    const frame = await frameOf(daemon, {
      ...renderRequestOf(
        renderBody(sid, root, {}, ["cc-candybar", "--config", file]),
      ),
      encoding: "frame",
      deadline: clock.now() + 5000,
    });
    await expect(
      replyOf(daemon, {
        v: PROTOCOL_VERSION,
        kind: "click",
        url: linkTo(frame, "SPIN"),
      }),
    ).rejects.toThrow(/renderer.*changed since it was read/);
    expect(fs.readFileSync(sessionFile, "utf8")).toBe(concurrent);
  } finally {
    await stop();
  }
});
