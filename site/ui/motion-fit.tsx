import { flushSync } from "react-dom";
import { createRoot } from "react-dom/client";
import JSON5 from "json5";
import { setValue, JSON5_DIALECT, type Path } from "../../src/config/json5-edit";
import { textHash } from "../../src/utils/seed";
import { graphical, type Projection } from "../../src/window-app/impact";
import { terminalProjection } from "../../src/window-app/terminal";
import { CLAUDE_STATUSLINE_INSET } from "../../src/render/statusline-geometry";
import type { Display, Guide } from "../guide-api";
import { Player } from "./player";
import { Bar } from "./bar";
import { pageBar } from "./controls";
import { windowRows } from "./presentation";

// [LAW:one-source-of-truth] A preset can pin a setting. Edit the same
// layer when fitting another renderer and when writing a portable choice.
export function settings(source: string) {
  const config = JSON5.parse(source);
  const globals = config.globals ?? {};
  const preset = globals.preset ?? "default";
  const pinned = config.presets?.[preset]?.globals ?? {};
  return {
    globals: { ...globals, ...pinned },
    edit(changes: Record<string, string>) {
      let edited = source;
      for (const [key, value] of Object.entries(changes)) {
        const path: Path = Object.hasOwn(pinned, key) ? ["presets", preset, "globals", key] : ["globals", key];
        edited = setValue(edited, path, JSON.stringify(value), JSON5_DIALECT);
      }
      return edited;
    },
  };
}

export const scenario = 27;

// Measure before retaining the picture. The live guide's clock continues
// even with the sample transcript paused.
async function displayed(guide: Guide, source: string, width: number, signal: AbortSignal) {
  signal.throwIfAborted();
  const warnings = guide.apply(source, scenario);
  if (warnings.length) throw Error(warnings.join(" "));
  const start = performance.now();
  for (;;) {
    const display = await guide.render({ width, rows: 40 });
    signal.throwIfAborted();
    display.commit();
    if (!display.pending.length) return display;
    if (performance.now() - start > 5000) throw Error("Still waiting for " + display.pending.join(", "));
    await new Promise((resolve) => setTimeout(resolve, 35));
    signal.throwIfAborted();
  }
}

function webProjection(host: HTMLElement, guide: Guide, display: Display) {
  const root = createRoot(host);
  const player = new Player(
    guide,
    () => {},
    (message) => {
      throw Error(message);
    },
  );
  try {
    flushSync(() => root.render(<Bar surface={pageBar(display)} player={player} />));
    const bar = host.querySelector<HTMLElement>(".bar")!;
    const web = graphical(bar, windowRows(display), bar.getBoundingClientRect());
    if (!web) throw Error("Could not measure WebKit rows.");
    return web;
  } finally {
    root.unmount();
  }
}

export async function fit(guide: Guide, source: string, columns: number, signal: AbortSignal) {
  await document.fonts.load("16px Powerline", "");
  await document.fonts.ready;
  signal.throwIfAborted();
  guide.scenario.pause();
  guide.showing(true);
  const config = settings(source);
  const terminal = await displayed(
    guide,
    config.edit({ renderer: "juiced", startupAnimation: "off" }),
    columns,
    signal,
  );
  if (terminal.window) throw Error("This preset did not select Juiced.");
  const display = await displayed(guide, config.edit({ renderer: "web" }), columns, signal);
  if (!display.window) throw Error("This preset did not select WebKit.");
  const measure = document.createElement("div");
  measure.className = "motion-fit grid-links web-bar";
  measure.inert = true;
  document.body.append(measure);
  try {
    measure.textContent = "0000000000";
    const bounds = measure.getBoundingClientRect();
    const cell = { width: bounds.width / 10, height: bounds.height };
    const webkit = webProjection(measure, guide, display);
    const ansi = terminalProjection(measure, windowRows(terminal), cell);
    const size = {
      w: Math.ceil(
        Math.max(
          (columns + CLAUDE_STATUSLINE_INSET) * cell.width,
          ...webkit.picture.lines.flat().map((g) => g.box.x + g.box.w),
        ),
      ),
      h: Math.max(display.lines.length, terminal.lines.length) * cell.height,
    };
    if (!size.h) throw Error("The fitted bar has no visible rows.");
    const signature = ({ picture }: Projection) =>
      picture.lines.map((line) => line.map((g) => [g.text, g.part, g.box, g.ink, g.paper]));
    const id = textHash(JSON.stringify([size, signature(webkit), signature(ansi)])).toString(16);
    return { config, webkit, ansi, terminal, cell, size, id };
  } finally {
    measure.remove();
  }
}
export type Fit = Awaited<ReturnType<typeof fit>>;
