import fs from "node:fs";
import path from "node:path";
import { buildSync } from "esbuild";
import {
  EASES,
  EFFECT_CATALOGUE,
  Effected,
  GlyphEffected,
  RichText,
  Style,
  scramble,
  type Renderable,
} from "@promptctl/rich-js";
import {
  drawPreparedStrip,
  prepareStrip,
  type BuildLineOptions,
} from "../../src/render/strip";
import { panelRows } from "../../src/bar-window/panel-rows";
import type { stagePanel } from "./packaged-webkit";

export const glyphProbe = () =>
  buildSync({
    entryPoints: ["test/browser/webkit-glyph-paint.tsx"],
    bundle: true,
    write: false,
    define: { "process.env.NODE_ENV": '"production"' },
    jsx: "automatic",
    format: "iife",
    globalName: "CandybarGlyphFixture",
  }).outputFiles[0]!.text;

export async function verifyGlyphPaint(
  probe: ReturnType<typeof stagePanel>["probe"],
  marker: string,
  images?: { source: string; destination: string },
) {
  const options: BuildLineOptions = {
    colorCompatibility: "truecolor",
    width: 80,
    wrap: true,
    padding: 1,
    endcaps: "powerline",
  };
  const cells = [
    new RichText(" é 界 👩‍💻 ab  🟢 ", {
      style: Style.parse("white on blue").withLink(
        "https://example.org/action",
      ),
    }),
    new RichText("next", { style: "white on red" }),
  ];
  const wrap = (row: Renderable) =>
    new Effected(
      new GlyphEffected(
        row,
        scramble({ seconds: 2, ease: EASES.linear }, 13).effect,
        { key: "bar" },
      ),
      EFFECT_CATALOGUE.loops.wheel({ z: 7 }),
      { key: "bar" },
    );
  const draw = (time: number) => {
    const { lines } = drawPreparedStrip(prepareStrip(cells, options), options, {
      kind: "moving",
      time,
      wrap,
    });
    return {
      rows: panelRows(
        { rows: lines.map((runs) => ({ kind: "bar", runs })) },
        () => "choose",
      ),
      nextChangeMs: 0,
    };
  };
  const observations = [];
  for (const [from, to] of [
    [2, 0.375],
    [0.375, 2],
  ] as const) {
    const initial = draw(from),
      next = draw(to);
    await probe(
      marker,
      `window.glyphScene=await opener.CandybarGlyphFixture.mount(document,${JSON.stringify(initial)}); return true;`,
    );
    try {
      const result = (await probe(
        marker,
        `return window.glyphScene.paint(${JSON.stringify(next)})`,
      )) as {
        painted: boolean;
        added: number;
        retained: boolean;
        before: unknown;
        after: unknown;
        text: string;
      };
      expect(result).toMatchObject({ painted: true, added: 0, retained: true });
      // The mount itself refused anything but a painter.
      expect(
        await probe(
          marker,
          `return window.glyphScene.outcomes(${JSON.stringify(next)})`,
        ),
      ).toEqual([
        { kind: "passing", why: "empty" },
        { kind: "lasting", why: "unmeasured" },
      ]);
      expect(result.after).toEqual(result.before);
      expect(result.text).toBe(
        next.rows.flatMap((row) => row.runs.map((run) => run.text)).join(""),
      );
      await probe(marker, "", "painted");
      await probe(
        marker,
        `window.glyphScene.reference(${JSON.stringify(next)});return true`,
      );
      const meanRgbError = await probe(marker, "", "reference");
      if (images) {
        fs.mkdirSync(images.destination, { recursive: true });
        for (const name of ["painted", "reference"])
          fs.copyFileSync(
            path.join(images.source, name + ".png"),
            path.join(images.destination, `glyph-${from}-to-${to}-${name}.png`),
          );
        fs.writeFileSync(
          path.join(images.destination, `glyph-${from}-to-${to}.json`),
          JSON.stringify({ from, to, meanRgbError, ...result }, null, 2),
        );
      }
      expect(meanRgbError).toBeLessThan(0.01);
      observations.push({ from, to, meanRgbError, ...result });
    } finally {
      await probe(marker, "window.glyphScene.close();return true");
    }
  }
  // A panel run always carries its attribute list.
  const run = (text: string, bg: string, attrs: string[] = []) => ({
    text,
    bg,
    attrs,
    fg: "CanvasText",
    clickable: true,
    action: "choose",
  });
  const view = (...runs: ReturnType<typeof run>[]) => ({
    rows: [{ role: "bar", runs }],
    nextChangeMs: 0,
  });
  // [LAW:verifiable-goals] Contrast the rounded edge with the panel in
  // both appearances. White on a light Canvas hid a second outline.
  const ellipse = (bg: string) =>
    view(run(" ".repeat(50), bg, ["encircle"]));
  const nextEllipse = ellipse("CanvasText");
  await probe(
    marker,
    `window.glyphScene=await opener.CandybarGlyphFixture.mount(document,${JSON.stringify(ellipse("Canvas"))});return true`,
  );
  try {
    const result = await probe(
      marker,
      `return window.glyphScene.paint(${JSON.stringify(nextEllipse)})`,
    );
    expect(result).toMatchObject({ painted: true, added: 0, retained: true });
    await probe(marker, "", "painted");
    await probe(
      marker,
      `window.glyphScene.reference(${JSON.stringify(nextEllipse)});return true`,
    );
    expect(await probe(marker, "", "reference")).toBeLessThan(0.002);
  } finally {
    await probe(marker, "window.glyphScene.close();return true");
  }
  for (const [first, next] of [
    [view(run("A", "green"), run("B", "red")), view(run("👩‍💻", "blue"))],
    [view(run("AB", "gray")), view(run("א", "red"), run("ב", "blue"))],
  ]) {
    await probe(
      marker,
      `window.glyphScene=await opener.CandybarGlyphFixture.mount(document,${JSON.stringify(first)});return true`,
    );
    try {
      const result = await probe(
        marker,
        `return window.glyphScene.paint(${JSON.stringify(next)})`,
      );
      expect(result).toMatchObject({ painted: false, text: "AB" });
    } finally {
      await probe(marker, "window.glyphScene.close();return true");
    }
  }
  return observations;
}
