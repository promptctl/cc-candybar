import { ABOUT_BUTTON, debugSampleLabel } from "../../src/config/about-labels";
import { Terminal } from "@xterm/xterm";
import { useLayoutEffect } from "react";
import { flushSync } from "react-dom";
import { createRoot } from "react-dom/client";
import type { Display, Guide } from "../../site/guide-api";
import { openConsole } from "../../site/ui/console";
import type { HitMap } from "../../site/ui/grid";
import { ConsoleBar } from "../../site/ui/handoff";
import { Player } from "../../site/ui/player";
import { Picker, type Selection } from "../../site/ui/inspect";
import { presentWindow } from "../../site/ui/presentation";
import { Terminal as Workspace, type WorkspaceOptions } from "../../site/ui/terminal";

const nextFrame = () => new Promise(requestAnimationFrame);
const origin = "https://example.org/";
const center = ({ x, y, width, height }: DOMRect) => document.elementFromPoint(x + width / 2, y + height / 2);
// xterm uses nonbreaking spaces for underlined links. Preserve text offsets.
const plain = (row: Element) => row.textContent!.replaceAll("\u00a0", " ");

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

// [LAW:behavior-not-structure] Aim at the first digit in the drawing.
// Starting at the button would also pass with a misplaced hit region.
function firstDigit(rows: Element[], count: number) {
  for (const row of rows) {
    const reading = /\b[\d,]+ tokens\b/.exec(plain(row));
    if (!reading) continue;
    if (reading[0] !== count + " tokens") throw Error("Unexpected reading " + reading[0]);
    let offset = reading.index;
    const walker = document.createTreeWalker(row, NodeFilter.SHOW_TEXT);
    for (let node = walker.nextNode(); node; node = walker.nextNode()) {
      const length = node.nodeValue!.length;
      if (offset >= length) {
        offset -= length;
        continue;
      }
      const digit = document.createRange();
      digit.setStart(node, offset);
      digit.setEnd(node, offset + 1);
      return digit;
    }
  }
  throw Error("Missing painted reading " + count + " tokens");
}

function clickReading(rows: Element[], count: number, opened: string[]) {
  const digit = firstDigit(rows, count);
  digit.startContainer.parentElement!.scrollIntoView({ block: "center", inline: "center" });
  const hit = center(digit.getBoundingClientRect());
  if (!(hit instanceof HTMLElement) || !hit.closest("button:enabled"))
    throw Error("No control under " + count + " tokens");
  hit.click();
  const urls = opened.splice(0);
  if (urls.length !== 1 || urls[0] !== origin + count)
    throw Error("Clicking " + count + " tokens opened " + JSON.stringify(urls));
}

export async function switchRenderers(guide: Guide) {
  const width = 66;
  const draw = () => guide.render({ width, rows: 40 });
  const notices = guide.apply(JSON.stringify({
    globals: { renderer: "web", palette: "dracula", padding: 1, endcaps: "powerline" },
    segments: {
      station: { template: "Oslo" },
      status: { template: `{{ webMeter 3 5 }}{{ link "${origin}" "Runway 22 ready" }}` },
      now: { template: `{{ link (printf "${origin}%v" .session.tokens) (printf "%v tokens" .session.tokens) }}` },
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

  const host = document.createElement("div");
  host.className = "lab";
  document.body.append(host);
  const root = createRoot(host);
  let problem = "";
  const opened: string[] = [];
  let hover: string | null = null;
  const player = new Player({
    ...guide,
    hover(action) {
      hover = action;
      return guide.hover(action);
    },
  }, () => {}, message => { problem = message; }, url => opened.push(url));
  let speed = 0.25;
  let picking = false;
  const picks: Selection[] = [];
  const ready = Promise.withResolvers<WorkspaceOptions["viewport"]>();
  function Console({ map, viewport }: WorkspaceOptions) {
    useLayoutEffect(() => { ready.resolve(viewport); }, [viewport]);
    return (
      <div className="agent-shell" style={{ width: 780, height: 550 }}>
        <div className="shell-host" />
        <Picker.Provider value={picking ? choice => picks.push(choice) : null}>
          <ConsoleBar map={map} player={player} speed={speed} />
        </Picker.Provider>
      </div>
    );
  }
  function render() {
    flushSync(() => root.render(
      <Workspace player={player} guide={guide} columns={width} screen={null} setColumns={() => {}} copy={async () => {}}>
        {options => <Console {...options} />}
      </Workspace>,
    ));
    if (problem) throw Error(problem);
  }
  render();
  const pane = host.querySelector<HTMLElement>(".agent-shell")!;
  const terminal = pane.querySelector<HTMLElement>(".shell-host")!;
  const links = pane.querySelector<HTMLElement>(".grid-links")!;
  const stage = () => pane.querySelector<HTMLElement>(".renderer-switch");
  const viewport = await ready.promise;
  const shell = openConsole(terminal, async () => {}, () => {}, () => {}, viewport);
  const rows = terminal.querySelector(".xterm-rows")!;
  const native = (map: HitMap) => map.cells
    ? Array.from(rows.children).slice(-map.visible)
    : Array.from(links.querySelectorAll(".line"));
  // [LAW:no-ambient-temporal-coupling] Observe the visible viewport at
  // publication. Waiting another frame or flushing React here would hide
  // stale controls. The timeout only reports a missing publication.
  async function displayed(display: Display) {
    const painted = Promise.withResolvers<HitMap>();
    function check() {
      const map = viewport.get();
      if (map?.display === display && map.visible) painted.resolve(map);
    }
    const stop = viewport.subscribe(check);
    const deadline = setTimeout(() => painted.reject(Error(problem || "No visible terminal reading")), 3000);
    try {
      check();
      const map = await painted.promise;
      if (problem) throw Error(problem);
      return map;
    } finally {
      clearTimeout(deadline);
      stop();
    }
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
    async function pick(label: string) {
      await choose(current.display, label);
      current = await show();
    }
    let turn = 0;
    let count = 0;
    async function recordResponse() {
      turn++;
      const usage = { input_tokens: 23, output_tokens: 9, cache_creation_input_tokens: 0, cache_read_input_tokens: 0 };
      count += usage.input_tokens + usage.output_tokens;
      guide.record([{ at: Date.now(), kind: "response", usage, calls: [{ id: "t" + turn, name: "Test" }],
        message: "m" + turn, request: "r" + turn }]);
      guide.record([{ at: Date.now(), kind: "result", ids: ["t" + turn] }]);
      const tokens = count + " tokens";
      const start = performance.now();
      for (;;) {
        current = await show();
        if (current.display.lines.flat().flatMap(c => c.runs).map(r => r.text).join("").includes(tokens)) return tokens;
        if (performance.now() - start > 1800) throw Error("Missing live " + tokens);
      }
    }
    // [LAW:behavior-not-structure] Exercise the menu against a running
    // console. The live menu stays clickable above the inert preview.
    for (const label of ["🍫", ABOUT_BUTTON, "Debug", "+16", "Animation", "Shatter"]) await pick(label);
    const bar = links.querySelector<HTMLElement>(".bar")!;
    const preview = bar.nextElementSibling as HTMLElement;
    if (!preview?.inert || !preview.textContent?.includes("Oslo") ||
        !preview.textContent.includes(debugSampleLabel(0)) || preview.textContent.includes("Debug") ||
        getComputedStyle(bar).opacity !== "1")
      throw Error("The preview should move only the live bar under Debug");
    const replay = Array.from(bar.querySelectorAll("button:enabled"))
      .find(button => button.textContent?.includes("Replay last"));
    if (!replay) throw Error("The replay button disappeared during playback");
    if (!replay.contains(center(replay.getBoundingClientRect())))
      throw Error("The preview covered the replay button");
    current = await show();
    if (current.display.window?.preview || !preview.isConnected)
      throw Error("A fresh reading replayed or cancelled the preview");
    await pick("Replay last");
    const again = bar.nextElementSibling as HTMLElement;
    if (preview.isConnected || !again?.inert || !again.textContent?.includes("Oslo"))
      throw Error("Replay did not replace the current animation");
    while (again.isConnected) await nextFrame();
    if (!current.display.window || getComputedStyle(bar).clipPath !== "none" ||
        !bar.textContent?.includes("Runway 22 ready") || !bar.textContent.includes("Animation ▾"))
      throw Error("The live window did not regain its bar after Debug");
    for (const label of [ABOUT_BUTTON, "look", "startup", "Type In · reverse", "▶ Preview"]) await pick(label);
    if (!bar.textContent?.includes("█▓") || bar.textContent.includes("startup"))
      throw Error("Look did not type the current bar after closing its menu");
    while (!current.display.lines.flat().some(cell => cell.link?.label.includes("🍫"))) {
      await nextFrame();
      current = await show();
    }
    for (const label of ["🍫", "look", "switch", "Shatter", "▶ Preview"]) await pick(label);
    const shatter = bar.nextElementSibling as HTMLElement;
    if (!shatter?.inert || !shatter.textContent?.includes("Oslo"))
      throw Error("Look did not exercise the selected transition");
    // A real click reaches the live bar before dispatching its link.
    bar.dispatchEvent(new PointerEvent("pointerdown", { bubbles: true }));
    if (shatter.isConnected || getComputedStyle(bar).opacity !== "1")
      throw Error("Input during preview did not restore the current controls");
    for (const label of ["🍫", "look", "switch", "Letters", "renderer"]) await pick(label);
    if (current.display.switchAnimation !== "letters")
      throw Error("The next handoff retained the earlier choice");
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
      const air = held.querySelector(":scope > div > canvas")!;
      // Change a real session reading during the same event. The moving
      // face and the signed controls have to be drawn from the updated bar.
      const tokens = await recordResponse();
      if (!air.isConnected || !plain(held).includes(tokens))
        throw Error("An incoming reading missed the original event " + tokens);
      while (pane.hasAttribute("data-switching") && !links.querySelector("button:enabled")) await nextFrame();
      const first = links.querySelector<HTMLButtonElement>("button:enabled");
      if (!first || !links.querySelector("button:disabled") || !held.isConnected ||
          !air.isConnected || links.inert || getComputedStyle(first).visibility !== "visible")
        throw Error("The first settled control was blocked by another label");
      first.focus({preventScroll:true});
      if (document.activeElement !== first) throw Error("Settled button did not receive keyboard focus");
      first.blur();
      while (pane.hasAttribute("data-switching")) await nextFrame();
      if (!held.isConnected || !held.querySelector("canvas") || held.querySelector(".grid-links") ||
          getComputedStyle(rows).clipPath !== "none" || !ink(native(current)).includes("Oslo") ||
          !links.querySelector('[aria-label="Runway 22 ready"]') || links.querySelector("button:disabled") || performance.now() - start < 2000)
        throw Error("Live readings and controls did not take over under the sparks");
      clickReading(native(current), count, opened);
      // The label's real target and its Inspect fragment refer to the
      // same placement even while the cooling material crosses both.
      const runway = links.querySelector<HTMLButtonElement>('[aria-label="Runway 22 ready"]')!;
      runway.scrollIntoView({ block: "center", inline: "center" });
      const box = runway.getBoundingClientRect();
      picking = true;
      render();
      const hit = center(box);
      const inspect = hit?.closest<HTMLButtonElement>("button[data-pick]");
      if (!held.isConnected || !inspect?.matches(":enabled") || !links.contains(inspect))
        throw Error("Missing inspected placement under the sparks at " + [box.x,box.y,innerWidth,innerHeight] + " in " + current.renderer + " on " + hit?.outerHTML.slice(0,140));
      inspect.click();
      if (picks.at(-1)?.name !== "status") throw Error("Inspected a neighboring placement");
      picking = false;
      render();
      while (stage()) await nextFrame();
      if (problem) throw Error(problem);
    }
    // Hold the graphical painter after it has requested a tick. The
    // renderer changes before React has replaced the original controls.
    const web = current.display;
    const schedulePaint = window.requestAnimationFrame;
    let late!: FrameRequestCallback;
    let sampled = 0;
    window.requestAnimationFrame = callback => { late = callback; return 0; };
    const closePaint = presentWindow(links, {
      ...web,
      window: { painted: web.window!.painted, nextChangeMs: () => 0, sample: () => { sampled++; return undefined; } },
    }, player);
    window.requestAnimationFrame = schedulePaint;
    await choose(web, "juiced statusline  ");
    late(performance.now());
    closePaint?.();
    if (sampled || web.current()) throw Error("Retired graphical paint ran after the switch");
    if (!stage()) throw Error("A pending graphical tick prevented a switch");
    const outgoing = await draw();
    await choose(outgoing, "WebKit window  ");
    current = await show();
    if (!current.display.window || links.inert || stage() || !links.querySelector("button:enabled"))
      throw Error("A reversal before the terminal arrived left the bar covered");

    await choose(current.display, "juiced statusline transitions");
    current = await show();
    await choose(current.display, "juiced statusline  ");
    current = await show();
    if (!current.cells || current.display.transitions || stage() || links.inert)
      throw Error("Disabled transitions must hand over directly");
    clickReading(native(current), count, opened);
    // The surface stays current across both readings. Its lifetime
    // alone cannot tell a stale link from the newly painted one.
    const previous = current;
    const oldLink = previous.display.lines.flat().find(cell => cell.link?.label === count + " tokens")?.link;
    if (!oldLink) throw Error("Missing outgoing token link");
    await recordResponse();
    clickReading(native(current), count, opened);
    if (!previous.display.current()) throw Error("Expected a change on the same renderer");
    player.activate(previous, oldLink);
    if (opened.length || !problem.includes("bar changed")) throw Error("A retired target was not refused");
    problem = "";
    player.activate(previous, () => { throw Error("Inspected a retired reading"); });
    if (!problem.includes("bar changed")) throw Error("A retired Inspect target was dropped silently");
    problem = "";

    const menu = links.querySelector<HTMLButtonElement>("button[data-action]:enabled")!;
    menu.focus({ preventScroll: true });
    if (!hover || hover !== menu.dataset.action) throw Error("Focus missed the live menu");
    player.hover(previous, null);
    if (!hover) throw Error("A retired control cleared the current hover");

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
    if (hover !== null) throw Error("The hover outlived its withdrawn control");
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
