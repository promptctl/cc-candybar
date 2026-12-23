import { flushSync } from "react-dom";
import { createRoot } from "react-dom/client";
import type { Guide } from "../../site/guide-api";
import { windowRows } from "../../site/ui/presentation";
import { Bar } from "../../site/ui/bar";
import { pageBar } from "../../site/ui/controls";
import { openConsole } from "../../site/ui/console";
import { Player } from "../../site/ui/player";
import { createViewport, type HitMap } from "../../site/ui/grid";
import {
  graphical,
  mountImpact,
  type Projection,
} from "../../src/window-app/impact";
import { shatter } from "../../src/render/impact";
import { transitions } from "../../src/render/animations";
import { pointBurst } from "../../src/render/launch";
import { center } from "../../src/render/picture";
import { simulate } from "../../src/render/particles";

// [LAW:verifiable-goals] Fit both endpoints with the real guide. Carry
// their runs in memory so the part symbols survive measurement.
export async function fitted(
  guide: Guide,
  width: number,
  renderer: "web" | "juiced",
  alternate: boolean,
) {
  const notices = guide.apply(
    JSON.stringify({
      globals: {
        renderer,
        webTransitions: false,
        juicedTransitions: false,
        padding: 1,
        palette: alternate ? "dracula" : "tokyo-night",
        endcaps: alternate ? "plain" : "powerline",
      },
      segments: {
        mark: { template: "◆" },
        project: { template: "candybar" },
        branch: {
          template: '{{ link "https://example.org/" "motion/impact" }}',
        },
        state: { template: alternate ? "42 passed" : "testing…" },
        duration: { template: '{{ bold "1m 18s" }}' },
        active: { template: renderer === "web" ? "WebKit" : "Juiced" },
      },
      root: {
        h: [
          { seg: "mark", id: "a" },
          "project",
          "branch",
          "state",
          "duration",
          { seg: "mark", id: "b" },
          "active",
        ],
      },
    }),
    0,
  );
  if (notices.length) throw Error(notices.join("\n"));
  const display = await guide.render({ width, rows: 32 });
  const host = document.createElement("div");
  host.style.cssText =
    "position:absolute;left:0;top:0;opacity:0;pointer-events:none;z-index:-1;width:1080px;height:320px;white-space:pre;font:17px/24px Powerline,Menlo,Consolas,monospace;font-variant-ligatures:none";
  document.body.append(host);
  if (renderer === "web") {
    if (!display.window) throw Error("Expected a graphical display");
    host.className = "grid-links web-bar";
    const root = createRoot(host);
    const player = new Player(
      guide,
      () => {},
      (message) => {
        throw Error(message);
      },
    );
    flushSync(() => root.render(<Bar surface={pageBar(display)} player={player} />));
    const live = host.querySelector<HTMLElement>(".bar")!;
    const projection = graphical(live, windowRows(display), live.getBoundingClientRect());
    if ("unmeasured" in projection) throw Error(projection.unmeasured);
    return {
      projection,
      live,
      remove() {
        root.unmount();
        host.remove();
      },
    };
  }
  if (display.window) throw Error("Expected a Juiced display");
  host.className = "agent-shell";
  const terminal = document.createElement("div");
  terminal.className = "shell-host";
  terminal.style.height = "100%";
  host.append(terminal);
  const ready = Promise.withResolvers<{
    visible: number;
    project: NonNullable<HitMap["cells"]>["project"];
    projection: Projection;
  }>();
  const viewport = createViewport();
  const shell = openConsole(terminal, { busy: false, run: async () => {}, interrupt: () => false }, () => {}, viewport);
  const stop = viewport.subscribe(() => {
    const map = viewport.get();
    if (map?.display !== display) return;
    if (!map.cells) return ready.reject(Error("No displayed Juiced rows"));
    const projection = map.cells.project();
    if (!projection) return ready.reject(Error("Juiced paint expired"));
    ready.resolve({ visible: map.visible, project: map.cells.project, projection });
  });
  shell.begin();
  shell.draw({ display, time: null, width }, false, width);
  const { visible, project, projection } = await ready.promise.finally(stop);
  const rows = terminal.querySelector(".xterm-rows")!;
  const live = rows.children[rows.childElementCount - visible] as HTMLElement;
  return {
    projection,
    live,
    project,
    remove() {
      shell.close();
      host.remove();
      if (viewport.get()) throw Error("The closed terminal still owns controls");
    },
  };
}

function trace(
  change: ReturnType<typeof mountImpact>,
  canvas: HTMLCanvasElement,
) {
  const c = canvas.getContext("2d")!;
  const transform = c.getTransform();
  // [LAW:verifiable-goals] Aim one spark from the penultimate letter of
  // "motion/impact" through the last. Font metrics decide where to launch,
  // never whether a random trajectory will encounter both erased cells.
  const cue = change.plan.cues.find(
    (c) =>
      c.kind === "exit" &&
      c.section.glyphs
        .map((g) => g.text)
        .join("")
        .includes("motion/impact"),
  )!;
  const letters = cue.section.glyphs.filter(
    (g) => g.part?.kind === "body" && g.text.trim(),
  );
  const [first, second] = letters.slice(-2);
  const origin = center(first!.box);
  const at = cue.start + 0.675 * (cue.end - cue.start);
  const travel = 21;
  const spark = {
    ...pointBurst(cue)[0]!,
    ...origin,
    at,
    vx: ((center(second!.box).x - origin.x) * 1000) / travel,
    vy: -16,
    radius: 1,
  };
  const flight = simulate([spark], { floor: origin.y + first!.box.h });
  for (const [index, glyph] of [first!, second!].entries()) {
    const ms = at + index * travel;
    const frame = change.at(ms);
    const { paint } = frame.faces.find((f) => f.solid.section === cue.section)!;
    if (paint.kind !== "letters") throw Error("Expected backspace");
    const { text } = paint;
    if (
      text.get(glyph.id) !== null ||
      text.get(letters[0]!.id) !== letters[0]!.text
    )
      throw Error("Expected an erased cell beside the surviving label");
    const { particles } = flight(ms);
    const { x, y } = particles[0]!;
    const b = glyph.box;
    if (x < b.x || x >= b.x + b.w || y < b.y || y >= b.y + b.h)
      throw Error("Spark missed its measured cell");
    const p = transform.transformPoint({ x, y });
    const light = () =>
      c
        .getImageData(Math.floor(p.x), Math.floor(p.y), 1, 1)
        .data.slice(0, 3)
        .reduce((s, v) => s + v, 0);
    change.draw({ ...frame, particles: [] });
    const background = light();
    change.draw({ ...frame, particles });
    if (light() - background <= 30)
      throw Error("No airborne light over an erased cell");
  }
}

function cursor(change: ReturnType<typeof mountImpact>, stage: HTMLElement) {
  const cue = change.plan.cues.find(
    (c) =>
      c.kind === "exit" &&
      c.section.glyphs.some(
        (g) =>
          g.text === " " &&
          g.run.attrs?.includes("bold") &&
          g.run.text.includes("1m 18s"),
      ),
  )!;
  const space = cue.section.glyphs.find(
    (g) => g.text === " " && g.run.attrs?.includes("bold"),
  )!;
  const frame = change.at(cue.start + 0.73 * (cue.end - cue.start));
  const { paint } = frame.faces.find((f) => f.solid.section === cue.section)!;
  if (paint.kind !== "letters" || !paint.text.get(space.id)?.trim())
    throw Error("Expected cursor over a space");
  change.draw(frame);
  // [LAW:behavior-not-structure] The same shade can occur in this column
  // on another row. CSS also rounds fractional lengths when serializing.
  const bar = stage.getBoundingClientRect();
  const { x, y } = center(space.box);
  const slot = Array.from(stage.querySelectorAll<HTMLElement>("span")).find(
    (n) => {
      if (n.textContent !== paint.text.get(space.id)) return false;
      const b = n.getBoundingClientRect();
      return (
        b.left <= bar.left + x &&
        b.right > bar.left + x &&
        b.top <= bar.top + y &&
        b.bottom > bar.top + y
      );
    },
  );
  if (!slot) throw Error(`No cursor at the fitted cell (${x}, ${y})`);
  const swatch = document.createElement("span");
  swatch.style.color = space.foreground;
  stage.append(swatch);
  const { fontWeight, color } = getComputedStyle(slot);
  const expected = getComputedStyle(swatch).color;
  if (fontWeight !== "700" || color !== expected)
    throw Error(`Cursor has ${fontWeight} ${color}, expected 700 ${expected}`);
  swatch.remove();
}

function checkPalette(stage: HTMLElement) {
  const bar = document.createElement("div");
  bar.style.colorScheme = "dark";
  const row = document.createElement("div");
  row.dataset.row = "";
  row.style.cssText = "color:CanvasText;background-color:Canvas";
  row.textContent = "AB";
  bar.append(row);
  stage.append(bar);
  const drawing = graphical(bar, [
    {
      runs: [
        { text: "A", bg: "#0156db" },
        { text: "B", attrs: ["reverse"] },
      ],
    },
  ], bar.getBoundingClientRect());
  if ("unmeasured" in drawing) throw Error(drawing.unmeasured);
  const [normal, reverse] = drawing.picture.lines[0]!;
  const swatch = document.createElement("span");
  swatch.style.color = normal!.foreground;
  swatch.style.backgroundColor = reverse!.foreground;
  stage.append(swatch);
  const actual = getComputedStyle(swatch);
  const expected = getComputedStyle(row);
  if (
    !normal!.foreground.startsWith("#") ||
    !reverse!.foreground.startsWith("#") ||
    normal!.foreground !== reverse!.paper ||
    actual.color !== expected.color ||
    actual.backgroundColor !== expected.backgroundColor
  )
    throw Error("System colors did not follow the dark bar");
  bar.remove();
  swatch.remove();
}

export async function probe(guide: Guide) {
  guide.scenario.pause();
  await document.fonts.load("17px Powerline", "\ue0b0");
  const stage = document.createElement("div");
  stage.className = "grid-links web-bar";
  stage.style.cssText =
    "top:110px;width:900px;height:300px;font:17px/24px Powerline,Menlo,Consolas,monospace";
  document.body.append(stage);
  checkPalette(stage);
  const web = await fitted(guide, 32, "web", false);
  const other = await fitted(guide, 32, "web", true);
  const view = { x: 0, y: -110, w: 920, h: 400 };
  const scrambleIn = transitions.scrambleIn.motion;
  const backspaceOut = transitions.backspaceOut.motion;
  function play(before: typeof web, after: typeof web, motion: typeof shatter) {
    const change = mountImpact(
      stage,
      before.projection,
      after.projection,
      view,
      { motion, seed: 12 },
    );
    const canvas = stage.querySelector("canvas")!;
    const frame = change.at(change.plan.cues[0]!.impact + 32);
    change.draw(frame);
    if (!frame.particles.length) throw Error("No fragments in flight");
    if (motion === backspaceOut) {
      trace(change, canvas);
      cursor(change, stage);
    }
    change.draw(change.at(change.plan.duration - 50));
    const visible = (node: HTMLElement) => node.innerText.replace(/\s/g, "");
    if (
      !visible(stage) ||
      visible(stage) !==
        after.projection.picture.lines
          .flat()
          .map((g) => g.text)
          .join("")
          .replace(/\s/g, "")
    )
      throw Error(
        "Final drawing differs from measured glyphs: " + visible(stage),
      );
    change.remove();
    if (stage.childElementCount) throw Error("Abandoned drawing");
  }
  play(web, other, shatter);
  const terminal = await fitted(guide, 32, "juiced", false);
  play(web, terminal, scrambleIn);
  play(terminal, web, backspaceOut);
  if (!terminal.project) throw Error("Expected actual Juiced rows");
  for (const endpoint of [web, other, terminal]) endpoint.remove();
  if (terminal.project())
    throw Error("Disposed terminal published an obsolete projection");
  stage.remove();
}
