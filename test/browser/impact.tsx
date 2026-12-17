import { flushSync } from "react-dom";
import { createRoot } from "react-dom/client";
import type { Guide } from "../../site/guide-api";
import { Bar } from "../../site/ui/bar";
import { openConsole } from "../../site/ui/console";
import { Player } from "../../site/ui/player";
import type { HitMap } from "../../site/ui/grid";
import {
  graphical,
  mountImpact,
  type Projection,
} from "../../src/window-app/impact";
import { fromJuiced, shatter, toJuiced } from "../../src/render/impact";
import type { Launch } from "../../src/render/launch";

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
        duration: { template: "1m 18s" },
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
    flushSync(() => root.render(<Bar display={display} player={player} />));
    const live = host.querySelector<HTMLElement>(".bar")!;
    const projection = graphical(
      live,
      display.window.painted ??
        display.lines.map((line) => ({ runs: line.flatMap((c) => c.runs) })),
    );
    if (!projection) throw Error("Graphical fit failed");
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
  const ready = Promise.withResolvers<HitMap>();
  const shell = openConsole(
    terminal,
    async () => {},
    () => {},
    () => {},
    (map) => {
      if (map?.display === display) ready.resolve(map);
    },
  );
  shell.begin();
  shell.draw({ display, time: null, width }, false, width);
  const map = await ready.promise;
  if (!map.project) throw Error("No displayed Juiced rows");
  const projection = await new Promise<Projection>(map.project);
  const rows = terminal.querySelector(".xterm-rows")!;
  const live = rows.children[
    rows.childElementCount - map.visible
  ] as HTMLElement;
  return {
    projection,
    live,
    remove() {
      shell.close();
      host.remove();
    },
  };
}

function trace(
  change: ReturnType<typeof mountImpact>,
  canvas: HTMLCanvasElement,
) {
  const c = canvas.getContext("2d")!;
  const transform = c.getTransform();
  const seen = new Map<Launch, { row: number; from: number }>();
  const breaks = change.plan.cues.filter((c) => c.kind === "exit");
  const start = Math.min(...breaks.map((c) => c.impact)),
    end = Math.max(...breaks.map((c) => c.end));
  for (let ms = start; ms < end; ms += 5) {
    const frame = change.at(ms);
    for (const { text, solid } of frame.faces) {
      if (!text) continue;
      const label = solid.section.glyphs.filter(
        (g) => g.part?.kind === "body" && g.text.trim(),
      );
      if (!label.some((g) => text.get(g.id) === g.text)) continue;
      const empty = label.filter((g) => !text.get(g.id)!.trim());
      for (const particle of frame.particles) {
        const { x, y, launch, heat } = particle;
        if (heat < 0.53) continue;
        const slot = empty.find(
          ({ box: b }) =>
            x >= b.x && x < b.x + b.w && y >= b.y && y < b.y + b.h,
        );
        if (!slot) continue;
        const prior = seen.get(launch);
        if (prior?.from === slot.from && prior.row === slot.row) continue;
        // [LAW:behavior-not-structure] Prove this piece contributes to
        // the pixel. Another hot core can be in the same cell.
        const p = transform.transformPoint({ x, y });
        const light = () =>
          c
            .getImageData(Math.floor(p.x), Math.floor(p.y), 1, 1)
            .data.slice(0, 3)
            .reduce((s, v) => s + v, 0);
        change.draw(frame);
        const present = light();
        change.draw({
          ...frame,
          particles: frame.particles.filter((q) => q !== particle),
        });
        if (present - light() <= 30) continue;
        if (prior?.row === slot.row) return;
        seen.set(launch, slot);
      }
    }
  }
  throw Error("No spark crossed two empty cells of a partly erased row");
}

export async function probe(guide: Guide) {
  guide.scenario.pause();
  await document.fonts.load("17px Powerline", "\ue0b0");
  const stage = document.createElement("div");
  stage.className = "grid-links web-bar";
  stage.style.cssText =
    "top:110px;width:900px;height:300px;font:17px/24px Powerline,Menlo,Consolas,monospace";
  document.body.append(stage);
  const web = await fitted(guide, 32, "web", false);
  const other = await fitted(guide, 32, "web", true);
  const view = { x: 0, y: -110, w: 920, h: 400 };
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
    if (motion === fromJuiced) trace(change, canvas);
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
  play(web, terminal, toJuiced);
  play(terminal, web, fromJuiced);
  for (const endpoint of [web, other, terminal]) endpoint.remove();
  stage.remove();
}
