import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { startBar, linksOf } from "../../scripts/lib/drive-bar";
import { DOOR_GLYPH } from "../../src/config/disclosure";
import { textOf, type Frame } from "../../src/render/frame";
import { startBarDaemon } from "../helpers/in-worker-daemon";
import { WORKER_SHELL } from "../helpers/session-environment";
import { effectsOf } from "../helpers/click";
import { placementDraftKey } from "../../src/config/placement-identity";

import { parseAndValidate } from "../../scripts/lib/draw-fixtures/parse-and-validate";
import { dealSettings } from "../../src/renderer/deal-settings";
import { tickFromMilliseconds } from "../../src/utils/instant";

jest.setTimeout(60_000);

test("deal, undo, refine one endcap at its wrench and save a reloadable look", async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "ccb-deal-"));
  const file = path.join(dir, "config.json5");
  const cell = "{{ .settings.leftEndcap }}/{{ .settings.rightEndcap }}";
  fs.writeFileSync(
    file,
    JSON.stringify({
      actions: {
        undoLook: { undo: true },
        redoLook: { redo: true },
        badDeal: { deal: { globals: ["shade", "missing"] } },
      },
      segments: {
        a: { template: "A=" + cell },
        b: { template: "B=" + cell },
        controls: {
          template:
            '{{ action "undoLook" "UNDO" }} {{ action "redoLook" "REDO" }} {{ action "badDeal" "BAD" }}',
        },
      },
      root: { h: ["a", "b", "controls"] },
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
    startBarDaemon,
  );
  const pair = (frame: Frame, name: string) => {
    const match = new RegExp(name + "=([a-z-]+)/([a-z-]+)").exec(textOf(frame));
    if (!match) throw new Error(`missing ${name} in ${textOf(frame)}`);
    return [match[1]!, match[2]!];
  };
  try {
    await bar.render();
    await bar.click(DOOR_GLYPH);
    const look = await bar.click("🎨 look");
    const deal = linksOf(look.rendered).find((l) => l.text === "🎰 deal")!;
    const first = await bar.stale(deal);
    expect(first.refused).toBeNull();
    const a = pair(first.rendered, "A"),
      b = pair(first.rendered, "B");
    expect([...a, ...b]).not.toContain("bar");
    expect((await bar.click("BAD")).refused).toContain("missing");
    const undo = await bar.click("UNDO");
    expect(pair(undo.rendered, "A")).toEqual(["bar", "bar"]);
    expect(pair(undo.rendered, "B")).toEqual(["bar", "bar"]);
    const redo = await bar.click("REDO");
    expect(pair(redo.rendered, "A")).toEqual(a);
    expect(pair(redo.rendered, "B")).toEqual(b);
    await bar.click("✎ arrange");
    const draft = await bar.stale(deal);
    expect(draft.refused).toBeNull();
    const cancelled = await bar.click("↩ cancel");
    expect(pair(cancelled.rendered, "A")).toEqual(a);
    expect(pair(cancelled.rendered, "B")).toEqual(b);
    if (!linksOf(cancelled.rendered).some((l) => l.text === "✎ arrange"))
      await bar.click(DOOR_GLYPH);
    await bar.click("✎ arrange");
    const wrench = await bar.click("🔧", 1);
    const picker = linksOf(wrench.rendered).find((l) =>
      l.text.includes("left endcap"),
    )!;
    const choices = await bar.follow(picker.url);
    const key = placementDraftKey(
      { preset: "default", id: "a", segment: "a" },
      "leftEndcap",
    );
    const replacement = a[0] === "prism" ? "capsule" : "prism";
    const option = linksOf(choices.rendered).find((l) =>
      effectsOf(l.url).some(
        (e) => e.args[1] === key && e.args[2] === replacement,
      ),
    )!;
    expect((await bar.follow(option.url)).refused).toBeNull();
    expect((await bar.click("✓ save")).refused).toBeNull();
    await bar.restart();
    const reloaded = await bar.render();
    expect(pair(reloaded, "A")).toEqual([replacement, a[1]]);
    expect(pair(reloaded, "B")).toEqual(b);
    expect(fs.readFileSync(bar.configPath, "utf8")).toContain(replacement);
  } finally {
    await bar.stop();
    fs.rmSync(dir, { recursive: true, force: true });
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
  const writes = dealSettings(config, scope, pick, at);
  expect(writes.map((w) => w.key)).toEqual([
    "shade",
    ...["a", "b"].map((id) =>
      placementDraftKey({ preset: "concert", id, segment: id }, "rightEndcap"),
    ),
  ]);
  expect(dealSettings(config, scope, pick, at)).toEqual(writes);
  expect(
    dealSettings(config, { placements: ["rightEndcap"] }, pick, at),
  ).toEqual(writes.slice(1));
  const outcomes = new Set(
    [0, 1, 2, 3, 4, 5, 6, 7].map((i) =>
      JSON.stringify(
        dealSettings(config, scope, pick, tickFromMilliseconds(1000 + i)),
      ),
    ),
  );
  expect(outcomes.size).toBeGreaterThan(1);
});
