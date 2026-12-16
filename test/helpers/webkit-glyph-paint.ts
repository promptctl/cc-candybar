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
  images: { source: string; destination: string },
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
  const numeric = (answer: unknown, probed: string) => {
    if (typeof answer !== "number")
      throw new Error(
        `the ${probed} probe answered ${JSON.stringify(answer)}, not a number`,
      );
    return answer;
  };
  // Each picture the native probe takes is copied out under its own name.
  fs.mkdirSync(images.destination, { recursive: true });
  const copyOut = (file: string, name: string) =>
    fs.copyFileSync(
      path.join(images.source, file),
      path.join(images.destination, name + ".png"),
    );
  const keepPicture = async (name: string) => {
    await probe(marker, "", "painted");
    copyOut("painted.png", name);
  };
  const differenceFromKept = async (name: string) => {
    const meanRgbError = await probe(marker, "", "reference");
    copyOut("reference.png", name);
    return numeric(meanRgbError, `reference (${name})`);
  };
  const scale = numeric(
    await probe(marker, "return window.devicePixelRatio"),
    "display scale",
  );
  type Scene = { rows: readonly unknown[]; nextChangeMs: number };
  // One comparison: what the canvas paints for `next` on a bar mounted as
  // `first`, against the styled draw of `next`, held to `budget`. The painted
  // bar is on the panel while `whilePainted` runs, before any picture is
  // kept, and the styled draw while `whileStyled` runs.
  const comparePainted = async <Seen>(
    name: string,
    first: Scene,
    next: Scene,
    budget: number,
    {
      whilePainted,
      whileStyled,
    }: {
      whilePainted: () => Promise<void>;
      whileStyled: () => Promise<Seen>;
    },
  ) => {
    await probe(
      marker,
      `window.glyphScene=await opener.CandybarGlyphFixture.mount(document,${JSON.stringify(first)});return true`,
    );
    try {
      const painted = (await probe(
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
      expect(painted).toMatchObject({ painted: true, added: 0, retained: true });
      await whilePainted();
      await keepPicture(`${name}-painted`);
      await probe(
        marker,
        `window.glyphScene.reference(${JSON.stringify(next)});return true`,
      );
      const meanRgbError = await differenceFromKept(`${name}-reference`);
      if (!(meanRgbError < budget))
        throw new Error(
          `the painted ${name} differs from its styled draw by a mean RGB error of ${meanRgbError} at scale ${scale}, over its budget of ${budget}; its pictures are in ${images.destination}`,
        );
      return { painted, meanRgbError, seen: await whileStyled() };
    } finally {
      await probe(marker, "window.glyphScene.close();return true");
    }
  };
  // The mean RGB error a painted glyph row may differ from its styled draw by.
  const glyphBudget = 0.01;
  const observations = [];
  for (const [from, to] of [
    [2, 0.375],
    [0.375, 2],
  ] as const) {
    const next = draw(to);
    const name = `glyph-${from}-to-${to}`;
    const { painted: result, meanRgbError } = await comparePainted(
      name,
      draw(from),
      next,
      glyphBudget,
      {
        whilePainted: async () =>
          // The mount itself refused anything but a painter.
          expect(
            await probe(
              marker,
              `return window.glyphScene.outcomes(${JSON.stringify(next)})`,
            ),
          ).toEqual([
            { kind: "passing", why: "empty" },
            { kind: "lasting", why: "unmeasured" },
          ]),
        whileStyled: async () => {},
      },
    );
    expect(result.after).toEqual(result.before);
    expect(result.text).toBe(
      next.rows.flatMap((row) => row.runs.map((run) => run.text)).join(""),
    );
    fs.writeFileSync(
      path.join(images.destination, `${name}.json`),
      JSON.stringify({ from, to, meanRgbError, ...result }, null, 2),
    );
    observations.push({ from, to, meanRgbError, ...result });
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
  // [LAW:verifiable-goals] A ring is the run's ink drawn over its paper. No
  // colour compared here is a system colour: paper and ink differ from each
  // other and from the Canvas of either appearance, so a lost rounded clip
  // and a displaced or missing ring change pixels on any machine. The run is
  // wide enough for its corners to be visible.
  const ringed = (attr: string, paper: string, ink: string) =>
    view({ ...run(" ".repeat(50), paper, [attr]), fg: ink });
  // The mean RGB error a painted ring may differ from its styled draw by. A
  // comparison at this budget can see a ring only if the ring's own ink is
  // worth more than it, so the one number is the ceiling and the floor.
  const ringBudget = 0.002;
  for (const attr of ["encircle", "frame"]) {
    const name = `ring-${attr}`;
    const { meanRgbError, seen: ringInk } = await comparePainted(
      name,
      ringed(attr, "green", "yellow"),
      ringed(attr, "blue", "yellow"),
      ringBudget,
      {
        whilePainted: async () => {},
        whileStyled: async () => {
          // The styled ring, then the same run with its ring in its paper's
          // colour: what moves is the ring's ink.
          await keepPicture(`${name}-ringed`);
          await probe(
            marker,
            `window.glyphScene.reference(${JSON.stringify(ringed(attr, "blue", "blue"))});return true`,
          );
          return differenceFromKept(`${name}-ring-erased`);
        },
      },
    );
    // Two blank pictures agree whatever was painted.
    if (!(ringInk > ringBudget))
      throw new Error(
        `the ${name} comparison could not see its ring at scale ${scale}: erasing the ring moves the styled draw by a mean RGB error of ${ringInk}, within the budget of ${ringBudget}; its pictures are in ${images.destination}`,
      );
    observations.push({ ring: attr, scale, meanRgbError, ringInk });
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
