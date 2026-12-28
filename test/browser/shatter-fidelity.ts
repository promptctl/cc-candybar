import { grid, surface } from "../../site/ui/shatter/art";
import { scene as prototype } from "../../site/ui/shatter/scene";
import { playback } from "../../site/ui/shatter/playback";
import { frames } from "../../site/ui/shatter/frame";
import { initializeRapier } from "@promptctl/candymotion/rapier";
import { stage } from "../../src/window-app/shatter-view";
import { contour, panelSurface } from "../../src/window-app/shatter-art";
import { shatterMotion } from "../../src/window-app/shatter-motion";
import { land } from "./runner";

// The original page is only an observer's reference. Drive the two
// implementations with the same artwork and independently fitted physics.
async function compare() {
  const cell = await grid();
  await initializeRapier();
  const profile = contour(document),
    meter = 1317;
  const reference = document.createElement("canvas"),
    target = document.createElement("canvas");
  const width = 960,
    height = 330;
  reference.style.cssText =
    target.style.cssText = `width:${width}px;height:${height}px`;
  document.body.append(reference, target);
  const original = prototype(reference),
    panel = stage(target);
  const read = document
    .createElement("canvas")
    .getContext("2d", { willReadFrequently: true })!;
  function pixels(canvas: HTMLCanvasElement) {
    read.canvas.width = canvas.width;
    read.canvas.height = canvas.height;
    read.drawImage(canvas, 0, 0);
    return read.getImageData(0, 0, canvas.width, canvas.height).data;
  }
  const measurements = [];
  for (const [seed, count, reverse] of [
    [813, 0, false],
    [813, 0, true],
    [3942, 24, false],
  ] as const) {
    const source = surface(reverse, false, cell, meter, seed, count);
    const next = surface(!reverse, false, cell, meter, seed, count);
    const extent = Math.max(source.extent, next.extent);
    original.resize(extent);
    const scale = Math.min(width / (extent + 100), height / 330);
    panel.resize({
      background: "#10101a",
      width,
      height,
      scale,
      left: -width / scale / 2,
      top: 30 - height / scale / 2,
    });
    const sample = frames(
      playback({
        source,
        next,
        gravity: 1600,
        seed,
        effects: {
          exit: "shatter",
          entry: "assemble",
          scramble: { overlay: true },
        },
      }).seek,
    );
    function fitted(art: typeof source) {
      const shift = -art.picture.lines[0]![0]!.box.x;
      const lines = art.picture.lines.map((line, i) =>
        line.map((g) => ({
          ...g,
          box: { ...g.box, x: g.box.x + shift, y: i * 30 },
        })),
      );
      return panelSurface(
        document,
        { units: "pixels", lines },
        profile,
        seed,
        1,
        width,
        {
          background: "transparent",
          font:
            "18px " +
            getComputedStyle(document.documentElement).getPropertyValue(
              "--mono",
            ),
        },
      ).surface!;
    }
    const before = fitted(source),
      after = fitted(next);
    const motion = shatterMotion(before.segments, after.segments, seed);
    for (const time of [
      0, 0.073, 0.219, 0.407, 0.735, 1.083, 1.579, 2.125, 2.871, 3.231, 4.533,
      6.21, 10,
    ]) {
      const expected = sample(time),
        actual = motion.sample(time);
      original.paint(expected, meter);
      panel.paint(actual, before, after);
      const a = pixels(reference),
        b = pixels(target);
      if (a.length !== b.length) throw Error("Mismatched viewport");
      let difference = 0,
        area = 0,
        originalLight = 0,
        renderedLight = 0;
      for (let i = 0; i < a.length; i += 4) {
        // Ignore empty night sky in both drawings. A blank canvas cannot
        // pass a similarity check by sharing a large dark background.
        if (
          Math.max(a[i]!, a[i + 1]!, a[i + 2]!, b[i]!, b[i + 1]!, b[i + 2]!) <
          40
        )
          continue;
        area++;
        for (let c = i; c < i + 3; c++) {
          difference += Math.abs(a[c]! - b[c]!);
          originalLight += a[c]!;
          renderedLight += b[c]!;
        }
      }
      const error = difference / (area * 3 * 255);
      const brightness = renderedLight / originalLight;
      measurements.push({ time, seed, reverse, error, brightness, area });
      if (expected.idle && actual.idle) break;
    }
    motion.dispose();
  }
  original.dispose();
  panel.dispose();
  return JSON.stringify(measurements);
}
land(compare());
