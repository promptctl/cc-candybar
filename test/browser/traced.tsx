import { flushSync } from "react-dom";
import { createRoot } from "react-dom/client";
import type { Display, Examples, Guide } from "../../site/guide-api";
import { Bar } from "../../site/ui/bar";
import { pageBar } from "../../site/ui/controls";
import { Player } from "../../site/ui/player";
import type { Result } from "../../src/bar-window/motion";
import { TRACE_MS, traceCall } from "../../src/window-app/tool-trace";
import { nextFrame, send } from "./runner";

type Call = { id: string; result: Result; target?: string };

// The project as the Qwen session publishes it, with its latest returned
// call, a test run, or none.
const project = (call?: Call) =>
  JSON.stringify({
    state: "running", warnings: 1, errors: 0, passed: 2, failed: 2, status: 503, probes: 7, failures: 2, detail: "",
    agent: {
      busy: false,
      undo: false,
      label: call ? "Ready · ✓ Test · " + call.result : "Ready",
      ...(call && { call: { id: call.id, target: call.target ?? "tests", result: call.result } }),
    },
  });

// [LAW:verifiable-goals] A returned call draws its path between the reading
// that made it and the reading it checked, as Chrome paints the Qwen bar:
// across its rows, on the bar as it is laid out now through a reflow
// mid-flight, under the pointer without taking it, never under reduced
// motion, and gone once the agent holds no call. Its return reads a failure
// apart from a pass.
export async function traced(guide: Guide) {
  returns();
  const examples = (await (await fetch("./examples.json")).json()) as Examples;
  guide.installPlugin("service", examples.plugins.service);
  // [LAW:one-source-of-truth] The config is applied once, as on the page:
  // a call reaches the bar as the session's data, not as a new config.
  const notices = guide.apply(examples.recipes.qwen, "qwen");
  if (notices.length) throw Error(notices.join("\n"));
  const host = document.createElement("div");
  host.className = "grid-links web-bar";
  host.style.cssText = "position:absolute;left:0;top:0;width:1080px;white-space:pre;font:17px/24px Powerline,Menlo,Consolas,monospace;font-variant-ligatures:none";
  document.body.append(host);
  const root = createRoot(host);
  const failures: string[] = [];
  const player = new Player(guide, () => {}, (message) => void failures.push(message));
  // A frame of the session's data at a width, drawn before the moment it is
  // shown, so each step is one commit and a frame, well inside a flight.
  const frame = async (call: Call | undefined, width: number) => {
    for (let attempt = 0; ; attempt++) {
      const drawn = await guide.render({ width, rows: 12 });
      if (!drawn.window) throw Error("Expected the WebKit window renderer");
      const held = drawn.fragments.flat().flatMap((part) => part.reading?.motion?.trace?.id ?? []);
      if (held.join() === (call?.id ?? "") && text(drawn).includes("Tests ·")) return drawn;
      if (attempt === 120) throw Error(`No frame held ${call?.id ?? "no call"}: ${held.join() || "none"} in ${text(drawn)}`);
      await new Promise((resolve) => setTimeout(resolve, 50));
    }
  };
  const call = async (next: Call | undefined, width: number) => {
    guide.setData("service", project(next));
    return frame(next, width);
  };
  // When the call on show returned, as the layer saw it: a flight is
  // TRACE_MS long, so a check that comes later says how late it read.
  let shown = 0;
  const show = async (drawn: Display) => {
    flushSync(() => root.render(<Bar surface={pageBar(drawn)} player={player} />));
    shown = performance.now();
    await nextFrame();
    await nextFrame();
  };
  const late = () => `read ${Math.round(performance.now() - shown)} ms into a ${TRACE_MS} ms flight`;
  try {
    await show(await call({ id: "call-0", result: "pass" }, 100));
    await document.fonts.ready;
    const bar = host.querySelector<HTMLElement>(".bar")!;
    const light = bar.querySelector<HTMLCanvasElement>(":scope > canvas:not(.prism-wake)");
    if (!light) throw Error("The bar mounted no motion layer");
    const lit = litPixels(light);
    if (lit().length) throw Error("A call the page opened on drew a path");

    const wide = await call({ id: "call-1", result: "fail" }, 100);
    const narrow = await frame({ id: "call-1", result: "fail" }, 40);
    await show(wide);
    const across = ends(bar);
    if (across.caller.top <= across.target.top) throw Error("The agent was expected on a row below Tests: " + JSON.stringify(across));
    const points = lit();
    joins(points, across, `Across the bar's rows, ${late()}`);
    // Where the path lies over the agent, a press reaches the agent.
    const area = light.getBoundingClientRect();
    const over = points.find((p) => within(p, across.caller))!;
    const pressed = document.elementFromPoint(area.left + over.x, area.top + over.y)?.closest<HTMLElement>("[data-motion]");
    if (pressed?.dataset.motion !== across.caller.key) throw Error(`A press on the path over the agent reached ${pressed?.textContent ?? "nothing"}`);

    await show(narrow);
    const wrapped = ends(bar);
    if (wrapped.caller.top === across.caller.top && wrapped.caller.left === across.caller.left)
      throw Error("The narrow bar was expected to move the agent: " + JSON.stringify(wrapped));
    joins(lit(), wrapped, `After a reflow mid-flight, ${late()}`);

    // A call whose destination is not on the bar has no path, and its
    // label still carries the result.
    await show(await call({ id: "call-nowhere", result: "warn", target: "deploy" }, 40));
    if (lit().length) throw Error("A call to a reading not on the bar drew a path");
    if (!bar.textContent!.includes("✓ Test · warn")) throw Error(`A call with no visible destination shows no result: ${bar.textContent}`);

    await send("Emulation.setEmulatedMedia", { features: [{ name: "prefers-reduced-motion", value: "reduce" }] });
    try {
      await show(await call({ id: "call-2", result: "fail" }, 40));
      if (lit().length) throw Error("Reduced motion drew a path");
      if (!bar.textContent!.includes("✓ Test · fail")) throw Error(`Under reduced motion the agent shows no result: ${bar.textContent}`);
    } finally {
      await send("Emulation.setEmulatedMedia", { features: [] });
    }

    await show(await call({ id: "call-3", result: "pass" }, 40));
    if (!lit().length) throw Error(`A call that returned with motion allowed drew no path, ${late()}`);
    await show(await call(undefined, 40));
    if (lit().length) throw Error("The path stayed after the agent held no call");
    if (failures.length) throw Error(failures.join("\n"));
  } finally {
    root.unmount();
    host.remove();
  }
}

const text = (display: Display) => display.lines.flat(2).flatMap((c) => c.runs.map((r) => r.text)).join("");

type Point = { x: number; y: number };

// The light layer's painted pixels, in CSS px from its corner.
function litPixels(light: HTMLCanvasElement) {
  return () => {
    const { width, height } = light;
    const scale = width / light.getBoundingClientRect().width;
    const pixels = light.getContext("2d")!.getImageData(0, 0, width, height).data;
    const points: Point[] = [];
    for (let i = 3; i < pixels.length; i += 4)
      if (pixels[i]! > 0) points.push({ x: ((i >> 2) % width) / scale, y: Math.floor((i >> 2) / width) / scale });
    return points;
  };
}

type Box = { left: number; right: number; top: number; bottom: number };
const within = (p: Point, box: Box) => p.x >= box.left && p.x <= box.right && p.y >= box.top && p.y <= box.bottom;

// The first line of the agent's reading and of the Tests reading, in the
// light layer's CSS px: every span of the reading on the row it starts on.
function ends(bar: HTMLElement) {
  const area = bar.getBoundingClientRect();
  const spans = Array.from(bar.querySelectorAll<HTMLElement>("[data-motion]"));
  const box = (text: string): Box & { key: string } => {
    const first = spans.find((s) => s.textContent!.includes(text));
    if (!first) throw Error(`${JSON.stringify(text)} was not drawn as a reading`);
    const row = first.getBoundingClientRect().top;
    const rects = spans
      .filter((s) => s.dataset.motion === first.dataset.motion && s.getBoundingClientRect().top === row)
      .map((s) => s.getBoundingClientRect());
    return {
      key: first.dataset.motion!,
      left: Math.min(...rects.map((r) => r.left)) - area.left,
      right: Math.max(...rects.map((r) => r.right)) - area.left,
      top: row - area.top,
      bottom: Math.max(...rects.map((r) => r.bottom)) - area.top,
    };
  };
  return { caller: box("✓ Test"), target: box("Tests ·") };
}

// The path reaches into both readings and stays between them: across the
// columns from one to the other, and no lower than the lower of the two.
function joins(points: readonly Point[], { caller, target }: ReturnType<typeof ends>, when: string) {
  const reach = 12;
  const seen = () => {
    if (!points.length) return "nothing is lit";
    const xs = points.map((p) => p.x), ys = points.map((p) => p.y);
    const span = (v: number[]) => `${Math.round(Math.min(...v))}–${Math.round(Math.max(...v))}`;
    return `${points.length} px lit across x ${span(xs)}, y ${span(ys)}`;
  };
  const inside = (box: Box) => points.some((p) => within(p, box));
  if (!inside(caller)) throw Error(`${when}, the path does not reach the agent at ${JSON.stringify(caller)}: ${seen()}`);
  if (!inside(target)) throw Error(`${when}, the path does not reach Tests at ${JSON.stringify(target)}: ${seen()}`);
  const left = Math.min(caller.left, target.left) - reach;
  const right = Math.max(caller.right, target.right) + reach;
  const bottom = Math.max(caller.bottom, target.bottom) + reach;
  const stray = points.find((p) => p.x < left || p.x > right || p.y > bottom);
  if (stray) throw Error(`${when}, the path lights ${Math.round(stray.x)},${Math.round(stray.y)} px, outside the readings it joins: ${seen()}`);
}

// [LAW:behavior-not-structure] On the way back, a failure and a pass read
// as different colours, and a finished call draws nothing.
function returns() {
  const source = { x: 10, y: 40, w: 60, h: 24 };
  const target = { x: 300, y: 40, w: 120, h: 24 };
  const hue = (result: Result, age: number) => {
    const canvas = document.createElement("canvas");
    canvas.width = 440;
    canvas.height = 80;
    const ctx = canvas.getContext("2d", { willReadFrequently: true })!;
    const drawn = traceCall(ctx, source, target, { id: "c", target: "tests", result }, age);
    const pixels = ctx.getImageData(0, 0, canvas.width, canvas.height).data;
    let red = 0, green = 0;
    for (let i = 0; i < pixels.length; i += 4) {
      const [r, g, a] = [pixels[i]!, pixels[i + 1]!, pixels[i + 3]!];
      if (a < 200) continue;
      if (r > g + 60) red++;
      if (g > r + 60) green++;
    }
    return { drawn, red, green };
  };
  const fail = hue("fail", TRACE_MS * 0.75);
  const pass = hue("pass", TRACE_MS * 0.75);
  if (!fail.red || fail.green) throw Error(`A failing return drew ${fail.red} red and ${fail.green} green pixels`);
  if (!pass.green || pass.red) throw Error(`A passing return drew ${pass.red} red and ${pass.green} green pixels`);
  const done = hue("fail", TRACE_MS);
  if (done.drawn || done.red || done.green) throw Error("A finished call still drew its path");
}
