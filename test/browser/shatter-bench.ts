import { controls, device, layoutShatter } from "../../src/window-app/controls";
import { sizeBar } from "../../src/window-app/terminal";
import { loadBarFonts } from "../../src/window-app/fonts";
import { partKey } from "../../src/render/part";
import type { PanelRow } from "../../src/render/picture";

declare const DRAIN_EACH_FRAME: boolean;
declare const PACED: boolean;
const host = (
  window as unknown as {
    webkit: {
      messageHandlers: {
        measured: { postMessage(s: string): void };
        pace: { postMessage(ms: number): void };
      };
    };
  }
).webkit.messageHandlers;
function pace(ms: number) {
  return new Promise<void>((advance) => {
    Object.assign(window, { advance });
    host.pace.postMessage(ms);
  });
}
const period = 1000 / 60;
const wall = performance.now.bind(performance);
const colors = [
  "#365bad",
  "#167d6f",
  "#66379f",
  "#b53a50",
  "#a45629",
  "#3b647e",
  "#5b489f",
];
function row(name: string, labels: string[]): PanelRow {
  return {
    role: name === "menu" ? "menu" : "bar",
    runs: labels.flatMap((text, i) => {
      const key = name + i,
        bg = colors[i % colors.length]!;
      const base = { attrs: [], clickable: true };
      return [
        {
          ...base,
          text,
          fg: "#ffffff",
          bg,
          [partKey]: { kind: "body" as const, key },
        },
        {
          ...base,
          text: "\ue0b0",
          fg: bg,
          bg:
            i + 1 === labels.length
              ? "#121212"
              : colors[(i + 1) % colors.length]!,
          [partKey]: {
            kind: "join" as const,
            left: key,
            right: i + 1 < labels.length ? name + (i + 1) : undefined,
          },
        },
      ];
    }),
  };
}
const closed = [
  row("workspace", [
    " candybar ",
    " Claude Code ",
    " ~/code/candybar/renderer ",
    " feature/live-shatter ",
    " +340 -91 ",
  ]),
  row("usage", [
    " Opus 4.6 ",
    " 87k tokens ",
    " 43% context ",
    " 2 agents ",
    " 4 tools ",
  ]),
];
const open = [
  row("menu", [
    " Menu ",
    " Looks ",
    " Saves & previews ",
    " Session ",
    " Effects ",
    " Commands ",
    " Setup ",
    " Help ",
    " Close ",
  ]),
  ...closed,
];

function summarize(values: number[]) {
  const sorted = values.slice().sort((a, b) => a - b);
  return {
    meanMs: values.reduce((a, b) => a + b, 0) / values.length,
    p95Ms: sorted[Math.ceil(values.length * 0.95) - 1],
    maxMs: sorted.at(-1),
    overBudget: values.filter((t) => t > period).length,
  };
}
async function measure() {
  const bar = document.querySelector("main")!;
  sizeBar(bar, { width: 10, height: 22 });
  await loadBarFonts(document);
  const gpu = await device();
  // Keep the independent monotonic clock for all cost measurements.
  let time = 0,
    id = 0;
  const pending = new Map<number, FrameRequestCallback>();
  Object.defineProperty(document, "visibilityState", { value: "visible" });
  Object.defineProperty(performance, "now", { value: () => time });
  window.requestAnimationFrame = (fn) => {
    pending.set(++id, fn);
    return id;
  };
  window.cancelAnimationFrame = (key) => {
    pending.delete(key);
  };
  function tick(delta = period) {
    time += delta;
    for (const [key, fn] of [...pending]) if (pending.delete(key)) fn(time);
  }
  const panel = controls(
    bar,
    gpu,
    () => {},
    (e) => {
      throw e;
    },
  );
  const pixel = new Uint8Array(4);
  const runs = [];
  for (const [action, rows, seed] of [
    ["startup", closed, 813],
    ["open", open, 2516685662],
    ["close", closed, 2499908043],
  ] as const) {
    const start = wall();
    panel.show(
      rows,
      rows,
      undefined,
      layoutShatter(action === "startup" ? "startup" : "menu", seed),
    );
    const layer = () =>
      bar.querySelector<HTMLCanvasElement>("canvas[data-shatter]");
    for (let i = 0; !layer() && i < 10; i++) tick();
    const canvas = layer(),
      gl = canvas?.getContext("webgl2");
    if (!canvas || !gl) throw Error("No WebGL layer for " + action);
    const drain = () =>
      gl.readPixels(0, 0, 1, 1, gl.RGBA, gl.UNSIGNED_BYTE, pixel);
    drain();
    const ready = wall();
    let previous = ready;
    let due = 1;
    const starts: number[] = [];
    const cpu: number[] = [],
      total: number[] = [];
    while (layer()) {
      if (PACED) await pace(ready + due * period - wall());
      const at = wall();
      // Paced runs include real jitter. A long draw can skip a refresh
      // and the solver must catch up on the following frame.
      tick(PACED ? at - previous : period);
      previous = at;
      if (!layer()) break;
      cpu.push(wall() - at);
      if (DRAIN_EACH_FRAME) drain();
      total.push(wall() - at);
      starts.push(at - ready);
      due = Math.max(due + 1, Math.floor((wall() - ready) / period) + 1);
      if (cpu.length > 600) throw Error(action + " did not settle");
    }
    drain();
    if (!cpu.length || gl.isContextLost() || gl.getError() !== gl.NO_ERROR)
      throw Error("Incomplete " + action);
    runs.push({
      action,
      width: canvas.width,
      height: canvas.height,
      seed,
      setupMs: ready - start,
      frames: cpu.length,
      elapsedMs: wall() - ready,
      ...(PACED
        ? {
            starts,
            fps: (starts.length * 1000) / starts.at(-1)!,
            missedRefreshes:
              Math.round(starts.at(-1)! / period) - starts.length,
          }
        : {}),
      cpu: summarize(cpu),
      ...(DRAIN_EACH_FRAME ? { synchronized: summarize(total) } : {}),
      frameMs: total,
    });
    panel.show(rows);
    tick();
  }
  panel.dispose();
  return { budgetMs: period, scale: devicePixelRatio, runs };
}
const report = (result: unknown) =>
  host.measured.postMessage(JSON.stringify(result));
measure().then(report, (e) => report({ error: String(e) + " " + e.stack }));
