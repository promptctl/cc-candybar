import { fillRasterText } from "@promptctl/motion";
import { grid, surface } from "../../site/ui/shatter/art";
import {
  entryEffects,
  type AssembleEffect,
} from "../../site/ui/shatter/effects";
import { scene as prototype } from "../../site/ui/shatter/scene";
import { playback } from "../../site/ui/shatter/playback";
import { frames } from "../../site/ui/shatter/frame";
import { partKey } from "../../src/render/part";
import { inPixels, pictureOf } from "../../src/render/picture";
import { stage } from "../../src/window-app/shatter-view";
import {
  contour,
  panelSurface,
  type Surface,
} from "../../src/window-app/shatter-art";
import type { PaintedFrame } from "../../src/window-app/shatter-menu";
import {
  shatterMotion,
  type Lettering,
} from "../../src/window-app/shatter-motion";
import { shatterDisplay } from "../../src/window-app/shatter";
import { handClock, land, readPixels } from "./runner";

type SurfaceEffect = Exclude<AssembleEffect, "assemble">;

function checkRasterText() {
  function fittedText() {
    const canvas = document.createElement("canvas");
    canvas.width = 144;
    canvas.height = 44;
    const pen = canvas.getContext("2d", { willReadFrequently: true })!;
    pen.scale(2, 2);
    pen.font = "italic bold 16px monospace";
    pen.fillStyle = "#81cfff";
    pen.textBaseline = "middle";
    return pen;
  }
  const plain = fittedText();
  const guarded = fittedText();
  const shadow = guarded.shadowColor;
  const fill = guarded.fillText;
  guarded.fillText = function (
    this: CanvasRenderingContext2D,
    ...args: Parameters<typeof fill>
  ) {
    if (this.shadowColor === shadow || this.shadowOffsetY === 0)
      throw Error("Fitted text left the Canvas display list cache enabled");
    fill.apply(this, args);
  };
  plain.fillText("Fitted →", 3, 11, 58);
  fillRasterText(guarded, "Fitted →", 3, 11, 58);
  plain.font = guarded.font = "128px monospace";
  plain.fillText("g", 3, -45, 58);
  fillRasterText(guarded, "g", 3, -45, 58);
  if (guarded.shadowColor !== shadow || guarded.shadowOffsetY !== 0)
    throw Error("Fitted text changed the next drawing's shadow");
  const reference = plain.getImageData(0, 0, 144, 44).data;
  const actual = guarded.getImageData(0, 0, 144, 44).data;
  if (!reference.some(Boolean) || actual.some((n, i) => n !== reference[i]))
    throw Error("Bypassing the Canvas text cache changed fitted pixels");
}

// [LAW:behavior-not-structure] Read the painted pixels and observe the
// browser's actual raster extraction and texture transfer boundaries.
function checkLiveArtwork(
  panel: ReturnType<typeof stage>,
  grid: readonly number[],
) {
  const width = 96,
    height = 64,
    background = "#202030";
  const viewport = { width, height, background, scale: 1, left: -48, top: 0 };
  function fit(text: string, font: string, previous?: Surface) {
    const art = pictureOf([
      {
        runs: [
          {
            text,
            fg: "#ffedbc",
            bg: "#415081",
            [partKey]: { kind: "body" as const, key: "preview" },
          },
        ],
      },
    ]);
    return panelSurface(
      inPixels(art, ({ row, from, to }) => ({
        x: from * 12,
        y: row * 30,
        w: (to - from) * 12,
        h: 30,
      })),
      grid,
      113,
      1,
      width,
      { background, font },
      undefined,
      previous,
    ).surface!;
  }
  const gl = panel.canvas.getContext("webgl2")!;
  const upload = gl.texSubImage2D;
  let uploads = 0;
  gl.texSubImage2D = new Proxy(upload, {
    apply(method, context, args) {
      uploads++;
      return Reflect.apply(method, context, args);
    },
  });
  const proto = CanvasRenderingContext2D.prototype;
  const snapshot = proto.getImageData;
  let snapshots = 0;
  const backing = new Set<HTMLCanvasElement>();
  proto.getImageData = function (
    this: CanvasRenderingContext2D,
    ...args: Parameters<typeof snapshot>
  ) {
    snapshots++;
    backing.add(this.canvas);
    return snapshot.apply(this, args);
  };
  function paint(surface: Surface, lettering?: Lettering) {
    const frame: PaintedFrame = {
      time: 0,
      idle: false,
      outgoing: [],
      incoming: surface.segments.map(() => ({
        kind: "surface",
        phase: "entry",
        effect: "scramble",
        progress: 0.5,
        seed: surface.seed,
        clearAt: 0,
        ignition: [0, 0, -1, 0],
        scramble: true,
        lettering,
      })),
    };
    panel.paint(viewport, frame, undefined, surface);
    const bytes = new Uint8Array(panel.canvas.width * panel.canvas.height * 4);
    if (!panel.readPixels(bytes))
      throw Error("Shatter context lost during live artwork");
    return bytes;
  }
  const equal = (a: Uint8Array, b: Uint8Array) =>
    a.every((pixel, i) => pixel === b[i]);
  try {
    const initial = fit("HHH", "18px monospace");
    const first = paint(initial);
    if (!snapshots || !uploads)
      throw Error(
        "Did not observe Shatter raster extraction and texture transfer",
      );
    const before = { snapshots, uploads, backing: backing.size };
    const same = fit("HHH", "18px monospace", initial);
    if (
      !equal(first, paint(same)) ||
      snapshots !== before.snapshots ||
      uploads !== before.uploads
    )
      throw Error(
        "An equivalent live label changed pixels or rebuilt its atlas",
      );
    const flicker = paint(same, { draw: 10, resolved: 0 });
    if (
      equal(flicker, paint(same, { draw: 11, resolved: 0 })) ||
      snapshots !== before.snapshots ||
      uploads !== before.uploads + 2
    )
      throw Error(
        "Scramble ticks must change letters without rerasterizing static art",
      );
    const ink = fit("AAA", "18px monospace", same);
    const changed = paint(ink);
    if (
      equal(first, changed) ||
      snapshots !== before.snapshots + 2 ||
      backing.size !== before.backing
    )
      throw Error(
        "New glyphs must repaint in the existing canvas backing and keep the alphabet",
      );
    const face = fit("AAA", "18px serif", ink);
    const fitted = paint(face);
    if (equal(changed, fitted))
      throw Error("Changing the fitted font must change its pixels");
    panel.clear();
    if (
      [...backing].some((canvas) => canvas.width !== 1 || canvas.height !== 1)
    )
      throw Error("The idle stage retained atlas backing");
    if (!equal(fitted, paint(face)))
      throw Error("Live redraw differed from a fresh atlas");
  } finally {
    gl.texSubImage2D = upload;
    proto.getImageData = snapshot;
    panel.clear();
  }
}

// [LAW:behavior-not-structure] Measure the signed change at each pixel.
// Matching stationary labels cannot hide a missing flash, a reversed
// scan or an unmoving scramble. A frozen renderer scores 1.
function motionError(
  previous: { a: Uint8ClampedArray; b: Uint8ClampedArray },
  current: { a: Uint8ClampedArray; b: Uint8ClampedArray },
) {
  let change = 0,
    error = 0;
  for (let i = 0; i < current.a.length; i += 4) {
    for (let c = i; c < i + 3; c++) {
      const expected = current.a[c]! - previous.a[c]!;
      const actual = current.b[c]! - previous.b[c]!;
      change += Math.abs(expected);
      error += Math.abs(actual - expected);
    }
  }
  if (!change) throw Error("The prototype was still during the comparison");
  return error / change;
}

// A viewport change can arrive between two display ticks. The old image
// remains visible until the next tick has a complete picture at the new size.
function checkResizeDuringMenu() {
  const bar = document.createElement("main");
  bar.style.cssText =
    "position:relative;width:96px;height:48px;font:16px/24px monospace";
  document.body.append(bar);
  const time = handClock();
  const display = shatterDisplay(bar, time.clock, time.now);
  const project = {
    role: "bar" as const,
    runs: [
      {
        text: "project",
        attrs: [],
        clickable: false,
        bg: "#2048f0",
        [partKey]: { kind: "body" as const, key: "project" },
      },
    ],
  };
  const menu = {
    role: "menu" as const,
    runs: [
      {
        text: "menu",
        attrs: [],
        clickable: false,
        bg: "#00c040",
        [partKey]: { kind: "body" as const, key: "menu" },
      },
    ],
  };
  const terminal = { width: 8, left: 0 };
  const playing = display.play(
    { rows: [project], terminal },
    { layout: "menu", seed: 12 },
    () => {},
    (error) => {
      throw error;
    },
    "play",
    2,
  );
  try {
    const next = { rows: [menu, project], terminal };
    if (!playing.present(next)) throw Error("The test menu did not start");
    const overlay = bar.querySelector<HTMLCanvasElement>("[data-shatter]")!;
    const before = readPixels(overlay);
    const visible = (image: ImageData) =>
      image.data.some((value, i) => i % 4 === 3 && value > 0);
    if (!visible(before) || !time.pending())
      throw Error("Expected the first menu picture before the next frame");

    bar.style.width = "111px";
    playing.present(next);
    const held = readPixels(overlay);
    if (
      held.width !== before.width ||
      held.height !== before.height ||
      held.data.some((value, i) => value !== before.data[i])
    )
      throw Error("Resizing cleared the displayed Shatter frame before paint");

    time.turn(1000 / 120);
    const resized = readPixels(overlay);
    if (resized.width <= before.width || !visible(resized))
      throw Error("The next menu frame did not paint the resized buffer");
  } finally {
    playing.dispose();
    display.dispose();
    bar.remove();
  }
}

// The original page is only an observer's reference. Drive the two
// implementations with the same artwork and independently fitted physics.
async function compare() {
  const cell = await grid();
  checkResizeDuringMenu();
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
  const gl = target.getContext("webgl2")!;
  const read = document
    .createElement("canvas")
    .getContext("2d", { willReadFrequently: true })!;
  function pixels(canvas: HTMLCanvasElement) {
    read.canvas.width = canvas.width;
    read.canvas.height = canvas.height;
    read.drawImage(canvas, 0, 0);
    return read.getImageData(0, 0, canvas.width, canvas.height).data;
  }
  function pass(
    seed: number,
    count: number,
    reverse: boolean,
    style?: SurfaceEffect,
  ) {
    const source = surface(reverse, !!style, cell, meter, seed, count);
    const next = surface(!reverse, !!style, cell, meter, seed, count);
    const extent = Math.max(source.extent, next.extent);
    original.resize(extent);
    const scale = Math.min(width / (extent + 100), height / 330);
    const viewport = {
      background: "#10101a",
      width,
      height,
      scale,
      left: -width / scale / 2,
      top: 30 - height / scale / 2,
    };
    const exit = style ?? "shatter",
      entry = style ?? "assemble";
    // The prototype editor represents y = x² with these Bézier handles.
    const ramp = {
      to: 8,
      curve: { kind: "cubic" as const, x1: 1 / 3, y1: 0, x2: 2 / 3, y2: 1 / 3 },
    };
    const demo = playback({
      source,
      next,
      gravity: 1600,
      seed,
      exit: { startRate: 0.75 },
      entry: { startRate: 0.75 },
      ramps: { shatter: ramp, assemble: ramp },
      effects: { exit, entry, scramble: { overlay: !style } },
    });
    const sample = frames(demo.seek);
    function fitted(art: typeof source) {
      const shift = -art.picture.lines[0]![0]!.box.x;
      const lines = art.picture.lines.map((line, i) =>
        line.map((g) => ({
          ...g,
          box: { ...g.box, x: g.box.x + shift, y: i * 30 },
        })),
      );
      return panelSurface({ units: "pixels", lines }, profile, seed, 1, width, {
        background: "transparent",
        font:
          "18px " +
          getComputedStyle(document.documentElement).getPropertyValue("--mono"),
      }).surface!;
    }
    const before = fitted(source),
      after = fitted(next);
    const motion = shatterMotion(
      before.segments,
      after.segments,
      seed,
      style ? { exit, entry, scramble: false } : undefined,
    );
    function render(time: number) {
      // The prototype interpolates between ticks. Compare the same instant
      // for both pictures or a glyph can change between the two samples.
      const actual = motion.sample(time);
      const lag = time * 120 - Math.round(actual.time * 120);
      if (lag < 0 || lag > 1)
        throw Error(`Shatter at ${time}s was ${lag} ticks behind`);
      const expected = sample(actual.time);
      original.paint(expected, meter);
      panel.paint(viewport, actual, before, after);
      const status = gl.getError();
      if (status !== gl.NO_ERROR)
        throw Error(`WebGL error ${status} at ${time}s in ${exit} → ${entry}`);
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
      return {
        a,
        b,
        metrics: { time, seed, reverse, error, brightness, area },
        idle: expected.idle && actual.idle,
      };
    }
    const measurements = [];
    const changes = [];
    if (style) {
      for (const phase of ["exit", "entry"] as const) {
        const start = phase === "exit" ? 0 : demo.assembly.first;
        // Sample Scramble while letters are changing, before the later
        // exit dissolve. The other styles expose their motion earlier.
        const [early, late] =
          style === "scramble" ? [0.316, 0.421] : [0.173, 0.321];
        const a = render(start + early),
          b = render(start + late);
        changes.push({ style, phase, error: motionError(a, b) });
        measurements.push(a.metrics, b.metrics, render(start + 0.79).metrics);
      }
      const settled = render(5);
      if (!settled.idle) throw Error(`${style} remained active at 5 seconds`);
      measurements.push(settled.metrics);
    } else {
      for (const time of [
        0, 0.073, 0.219, 0.407, 0.735, 1.083, 1.579, 2.125, 2.871, 3.231, 4.533,
        6.21, 10,
      ]) {
        const snapshot = render(time);
        measurements.push(snapshot.metrics);
        if (snapshot.idle) break;
      }
    }
    motion.dispose();
    panel.clear();
    return { measurements, changes };
  }
  const physical = [
    pass(813, 0, false),
    pass(813, 0, true),
    pass(3942, 24, false),
  ].flatMap(({ measurements }) => measurements);
  // Opposite directions keep the departing and arriving waves distinct.
  const surfaces = (Object.keys(entryEffects) as AssembleEffect[])
    .filter((style) => style !== "assemble")
    .map((style) => pass(12, 0, false, style));
  checkRasterText();
  checkLiveArtwork(panel, profile);
  original.dispose();
  panel.dispose();
  return JSON.stringify({ physical, surfaces });
}
land(compare());
