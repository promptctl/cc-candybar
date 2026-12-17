import { Terminal } from "@xterm/xterm";
import { flushSync } from "react-dom";
import { createRoot } from "react-dom/client";
import type { Display, Guide } from "../../site/guide-api";
import { openConsole } from "../../site/ui/console";
import type { HitMap } from "../../site/ui/grid";
import { ConsoleBar } from "../../site/ui/handoff";
import { Player } from "../../site/ui/player";

const nextFrame = () => new Promise(requestAnimationFrame);

// [LAW:behavior-not-structure] A link can cover several runs. Compare
// their painted seams, cell colors and position, including repeated labels.
function ink(rows: Element[]) {
  return JSON.stringify(rows.flatMap(row =>
    Array.from(row.querySelectorAll<HTMLElement>("span:not(:has(span))"), span => {
      const { x, y, width } = span.getBoundingClientRect();
      const { color, backgroundColor } = getComputedStyle(span);
      return [span.textContent, x, y, width, color, backgroundColor];
    }),
  ));
}

export async function switchRenderers(guide: Guide) {
  const width = 66;
  const draw = () => guide.render({ width, rows: 40 });
  const notices = guide.apply(JSON.stringify({
    globals: { renderer: "web", palette: "dracula", padding: 1, endcaps: "powerline" },
    segments: {
      station: { template: "Oslo" },
      status: { template: '{{ webMeter 3 5 }}{{ link "https://example.org/" "Runway 22 ready" }}' },
      now: { template: "Northbound · Boarding" },
    },
    root: { h: [{ seg: "station", id: "a" }, "status", "now", { seg: "station", id: "b" }] },
  }), "qwen");
  if (notices.length) throw Error(notices.join("\n"));
  async function choose(display: Display, name: string) {
    const action = display.lines.flat().find(cell => cell.link?.label.includes(name))?.link;
    if (!action) throw Error("Missing menu choice " + name);
    const refusal = await guide.activate(action.url);
    if (refusal) throw Error(refusal);
  }
  for (const label of ["🍫", "look", "renderer"]) {
    const display = await draw();
    display.commit();
    await choose(display, label);
  }

  const host = document.createElement("div");
  host.className = "lab";
  document.body.append(host);
  const root = createRoot(host);
  let problem = "";
  const player = new Player(guide, () => {}, message => { problem = message; });
  let speed = 0.25;
  let shown: HitMap | null = null;
  function present(map: HitMap | null) {
    shown = map;
    render();
  }
  function render() {
    flushSync(() => root.render(
      <div className="agent-shell" style={{ width: 780, height: 550 }}>
        <div className="shell-host" />
        <ConsoleBar map={shown} player={player} speed={speed} />
      </div>,
    ));
    if (problem) throw Error(problem);
  }
  present(null);
  const pane = host.querySelector<HTMLElement>(".agent-shell")!;
  const terminal = pane.querySelector<HTMLElement>(".shell-host")!;
  const links = pane.querySelector<HTMLElement>(".grid-links")!;
  const stage = () => pane.querySelector<HTMLElement>(".renderer-switch");
  const shell = openConsole(terminal, async () => {}, () => {}, () => {}, present);
  const rows = terminal.querySelector(".xterm-rows")!;
  const native = (map: HitMap) => map.cells
    ? Array.from(rows.children).slice(-map.visible)
    : Array.from(links.querySelectorAll(".line"));
  async function displayed(display: Display) {
    while (shown?.display !== display) await nextFrame();
    return shown;
  }
  async function show() {
    const display = await draw();
    shell.draw({ display, time: null, width }, false, width);
    return displayed(display);
  }

  try {
    shell.write("Arrival board\n" + "completed\n".repeat(30));
    shell.begin();
    let current = await show();
    if (!current.display.window || current.visible < 3) throw Error("Expected a wrapped WebKit menu");
    await nextFrame();
    for (const name of ["juiced statusline  ", "WebKit window  "]) {
      const before = ink(native(current));
      const meter = links.querySelector<HTMLCanvasElement>("canvas:not(.prism-wake)");
      const pixels = meter?.toDataURL();
      if (current.display.window && !pixels) throw Error("Expected a live meter");
      await choose(current.display, name);
      // [LAW:no-ambient-temporal-coupling] Deliver output in the gap between
      // the choice and the first read from the new renderer.
      shell.write("Completed before " + name.trim());
      while (!rows.textContent!.includes("Completed before " + name.trim())) await nextFrame();
      const held = stage();
      if (!held?.inert || !links.inert) throw Error("Failed to retain the departing " + current.renderer);
      if (!before.includes("Oslo")) throw Error("Station missing from the live " + current.renderer);
      const frozen = ink(Array.from(held.querySelectorAll(current.cells ? ".xterm-rows > div" : ".line")));
      if (frozen !== before) {
        let at = 0;
        while (before[at] === frozen[at]) at++;
        const excerpt = (value: string) => value.slice(Math.max(0, at - 30), at + 80);
        throw Error("Departing " + current.renderer + " changed from " + excerpt(before) + " to " + excerpt(frozen));
      }
      if (meter && held.querySelector("canvas")?.toDataURL() !== pixels)
        throw Error("The frozen bar lost its live meter");
      current = await show();
      const start = performance.now();
      if (!links.inert || !held.isConnected || getComputedStyle(links).visibility !== "hidden" ||
          getComputedStyle(rows).clipPath === "none" || !rows.textContent!.includes("❯"))
        throw Error("Expected one drawing below the prompt");
      // Speed changes keep the same event. Half a second of quarter-speed
      // playback must not restart or finish it.
      if (speed === 0.25) {
        while (performance.now() - start < 500) await nextFrame();
        // A write can replace the presentation without changing the
        // display. Changing rate must use that latest mounted viewport.
        shell.write("Results received");
        while (!rows.textContent!.includes("Results received")) await nextFrame();
        if (current.cells?.project()) throw Error("The old viewport survived a new write");
        speed = 0.5;
        render();
      }
      while (links.inert) await nextFrame();
      if (!held.isConnected || !held.querySelector("canvas") || held.querySelector(".grid-links") ||
          getComputedStyle(rows).clipPath !== "none" || !ink(native(current)).includes("Oslo") ||
          !links.querySelector('[aria-label="Runway 22 ready"]') || performance.now() - start < 2000)
        throw Error("Live readings and controls did not take over under the sparks");
      while (stage()) await nextFrame();
      if (problem) throw Error(problem);
    }
    await choose(current.display, "juiced statusline transitions");
    current = await show();
    await choose(current.display, "juiced statusline  ");
    current = await show();
    if (!current.cells || current.display.transitions || stage() || links.inert)
      throw Error("Disabled transitions must hand over directly");

    // [LAW:no-ambient-temporal-coupling] Hold browser paint while two
    // terminal writes finish. Only the last viewport can be presented.
    const resume = Promise.withResolvers<void>();
    const schedule = window.requestAnimationFrame;
    window.requestAnimationFrame = callback => schedule(t => {
      void resume.promise.then(() => callback(t));
    });
    async function deliver() {
      const written = Promise.withResolvers<void>();
      const display = { ...current.display, commit: () => written.resolve() };
      shell.draw({ display, time: null, width }, false, width);
      await written.promise;
      return display;
    }
    await deliver();
    // xterm can yield after parsing the footer. Deliver the held render
    // there, before the next write can restore the caret and commit.
    const caret = Promise.withResolvers<() => void>();
    const write = Terminal.prototype.write;
    let chunks = 0;
    Terminal.prototype.write = function (bytes, done) {
      if (++chunks === 2) {
        Terminal.prototype.write = write;
        caret.resolve(() => write.call(this, bytes, done));
      } else write.call(this, bytes, done);
    };
    shell.write("Gate reopened");
    const finish = await caret.promise;
    window.requestAnimationFrame = schedule;
    resume.resolve();
    while (!rows.textContent!.includes("Gate reopened")) await nextFrame();
    if (links.childElementCount || current.cells.project())
      throw Error("The previous targets outlived a parsed replacement");
    const last = deliver();
    finish();
    await displayed(await last);
    if (!rows.textContent!.includes("Gate reopened") || current.cells.project())
      throw Error("Late paint lost the transcript or left the old capture active");
  } finally {
    shell.close();
    root.unmount();
    host.remove();
  }
}
