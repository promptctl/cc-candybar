import { controls, device, layoutShatter } from "../../src/window-app/controls";
import { sizeBar } from "../../src/window-app/terminal";
import { loadBarFonts } from "../../src/window-app/fonts";
import {
  entryStyles,
  exitStyles,
  type ShatterStyle,
} from "../../src/window-app/shatter-style";
import { partKey } from "../../src/render/part";
import type { PanelRow } from "../../src/render/picture";

declare const TARGET_HZ: number;
declare const DRAIN_EACH_FRAME: boolean;
declare const PACED: boolean;
declare const DISPLAY: boolean;
declare const PAIR: string | null;
const host = (
  window as unknown as {
    webkit: {
      messageHandlers: {
        measured: { postMessage(s: string): void };
        pace: { postMessage(request: number | "next" | "stop"): void };
      };
    };
  }
).webkit.messageHandlers;
function pace(ms: number | "next") {
  return new Promise<number | undefined>((advance) => {
    Object.assign(window, { advance });
    host.pace.postMessage(ms);
  });
}
const period = 1000 / TARGET_HZ;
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

function cycle(style: ShatterStyle, closeEntry = style.entry) {
  return [
    ["startup", closed, 813, style],
    ["open", open, 2516685662, style],
    ["close", closed, 2499908043, { ...style, entry: closeEntry }],
  ] as const;
}

// [LAW:one-source-of-truth] Derive coverage from the live catalog. The
// benchmark and the renderer must agree on every style in both directions.
function transitions(pair: string | null) {
  const policies = ["random", "auto"] as const;
  if (pair !== null) {
    const [out, into, extra] = pair.split(":");
    const exit = [...exitStyles, ...policies].find((s) => s === out);
    const entry = [...entryStyles, ...policies].find((s) => s === into);
    if (!exit || !entry || extra !== undefined)
      throw Error("Unknown exit:entry pair " + pair);
    return cycle({ exit, entry });
  }
  const matching = exitStyles.map<ShatterStyle>((exit) => ({
    exit,
    entry: exit === "shatter" ? "assemble" : exit,
  }));
  for (const entry of entryStyles)
    if (!matching.some((style) => style.entry === entry))
      throw Error("Unpaired entrance " + entry);
  // Rotate entrances on closing to cover different release and arrival
  // combinations without changing the selected exit.
  return [
    ...matching.flatMap((style, i) =>
      cycle(style, matching[(i + 1) % matching.length]!.entry),
    ),
    ...policies.flatMap((style) => cycle({ exit: style, entry: style })),
  ];
}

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
  function tick(at = time + period) {
    time = at;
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
  for (const [action, rows, seed, style] of transitions(PAIR)) {
    const label = `${action} ${style.exit}:${style.entry}`;
    const start = wall();
    panel.show(
      rows,
      rows,
      undefined,
      layoutShatter(action === "startup" ? "startup" : "menu", seed, style),
    );
    const layer = () =>
      bar.querySelector<HTMLCanvasElement>("canvas[data-shatter]");
    for (let i = 0; !layer() && i < 10; i++) tick();
    const canvas = layer(),
      gl = canvas?.getContext("webgl2");
    if (!canvas || !gl) throw Error("No WebGL layer for " + label);
    // Retiring the stage releases its backing store by resizing it to 1×1.
    const { drawingBufferWidth: width, drawingBufferHeight: height } = gl;
    if (width <= 1 || height <= 1)
      throw Error("No active drawing buffer for " + label);
    const drain = () =>
      gl.readPixels(0, 0, 1, 1, gl.RGBA, gl.UNSIGNED_BYTE, pixel);
    drain();
    const ready = wall();
    const playbackStart = time;
    let due = 1;
    const starts: number[] = [];
    const targets: number[] = [];
    const cpu: number[] = [],
      total: number[] = [];
    while (layer()) {
      const target = DISPLAY
        ? await pace("next")
        : PACED
          ? await pace(ready + due * period - wall())
          : undefined;
      const at = wall();
      // The display target is elapsed from the native origin. The timer
      // path advances by observed wall time including wake delays.
      tick(playbackStart + (target ?? (PACED ? at - ready : due * period)));
      if (!layer()) break;
      cpu.push(wall() - at);
      if (DRAIN_EACH_FRAME) drain();
      total.push(wall() - at);
      starts.push(at - ready);
      if (target !== undefined) targets.push(target);
      due++;
      if (PACED) due = Math.max(due, Math.floor((wall() - ready) / period) + 1);
      if (time - playbackStart > 10_000) throw Error(label + " did not settle");
    }
    if (DISPLAY) host.pace.postMessage("stop");
    drain();
    if (!cpu.length || gl.isContextLost() || gl.getError() !== gl.NO_ERROR)
      throw Error("Incomplete " + label);
    runs.push({
      action,
      exit: action === "startup" ? null : style.exit,
      entry: style.entry,
      width,
      height,
      seed,
      setupMs: ready - start,
      frames: cpu.length,
      elapsedMs: wall() - ready,
      ...(PACED || DISPLAY
        ? {
            starts,
            fps: (starts.length * 1000) / starts.at(-1)!,
            missedRefreshes:
              Math.round(starts.at(-1)! / period) - starts.length,
          }
        : {}),
      ...(DISPLAY ? { targets } : {}),
      cpu: summarize(cpu),
      ...(DRAIN_EACH_FRAME ? { synchronized: summarize(total) } : {}),
      frameMs: total,
    });
    panel.show(rows);
    tick();
  }
  panel.dispose();
  return {
    targetHz: TARGET_HZ,
    budgetMs: period,
    paced: PACED,
    display: DISPLAY,
    scale: devicePixelRatio,
    runs,
  };
}
const report = (result: unknown) =>
  host.measured.postMessage(JSON.stringify(result));
measure().then(report, (e) => report({ error: String(e) + " " + e.stack }));
