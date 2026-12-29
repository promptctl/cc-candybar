import { Terminal } from "@xterm/xterm";
import type { Display, Guide } from "../../site/guide-api";
import { inkedBar } from "../../site/ui/bar";
import { animateWindow } from "../../site/ui/presentation";
import { aimAt, awaited, mouse, nextFrame, until } from "./runner";
import { center, openWorkspace } from "./workspace";

const origin = "https://example.org/";
// xterm uses nonbreaking spaces for underlined links. Preserve text offsets.
const plain = (row: Element) => row.textContent!.replaceAll("\u00a0", " ");

// [LAW:behavior-not-structure] A link can cover several runs. Compare
// their painted seams, cell colors and position, including repeated labels.
function ink(rows: Element[]) {
  return JSON.stringify(
    rows.flatMap((row) =>
      Array.from(
        row.querySelectorAll<HTMLElement>("span:not(:has(span))"),
        (span) => {
          const { x, y, width } = span.getBoundingClientRect();
          const { color, backgroundColor } = getComputedStyle(span);
          return [span.textContent, x, y, width, color, backgroundColor];
        },
      ),
    ),
  );
}

// [LAW:behavior-not-structure] Aim at the first digit in the drawing.
// Starting at the button would also pass with a misplaced hit region.
function firstDigit(rows: Element[], count: number) {
  for (const row of rows) {
    const reading = /\b[\d,]+ tokens\b/.exec(plain(row));
    if (!reading) continue;
    if (reading[0] !== count + " tokens")
      throw Error("Unexpected reading " + reading[0]);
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
  digit.startContainer.parentElement!.scrollIntoView({
    block: "center",
    inline: "center",
  });
  const hit = center(digit.getBoundingClientRect());
  if (!(hit instanceof HTMLElement) || !hit.closest("button:enabled"))
    throw Error("No control under " + count + " tokens");
  hit.click();
  const urls = opened.splice(0);
  if (urls.length !== 1 || urls[0] !== origin + count)
    throw Error("Clicking " + count + " tokens opened " + JSON.stringify(urls));
}

export async function switchRenderers(
  guide: Guide,
  paths: Record<"startup" | "switch" | "renderer", string[]>,
) {
  const width = 66;
  const draw = () => guide.render({ width, rows: 40 });
  const notices = guide.apply(
    JSON.stringify({
      globals: {
        renderer: "web",
        palette: "dracula",
        padding: 1,
        endcaps: "powerline",
      },
      actions: { disableFade: { set: "juicedTransitions", to: "false" } },
      segments: {
        station: { template: '{{ action "disableFade" "Oslo" }}' },
        status: {
          template: `{{ webMeter 3 5 }}{{ link "${origin}" "Runway 22 ready" }}`,
        },
        now: {
          template: `{{ link (printf "${origin}%v" .session.tokens) (printf "%v tokens" .session.tokens) }}`,
        },
      },
      root: {
        h: [
          { seg: "station", id: "a" },
          "status",
          "now",
          { seg: "station", id: "b" },
        ],
      },
    }),
    "qwen",
  );
  if (notices.length) throw Error(notices.join("\n"));
  async function choose(display: Display, name: string) {
    const action = display.lines
      .flat()
      .find((cell) => cell.link?.label.includes(name))?.link;
    if (!action) throw Error("Missing menu choice " + name);
    const refusal = await guide.activate(action.url);
    if (refusal) throw Error(refusal);
  }

  const {
    state,
    player,
    pane,
    links,
    rows,
    shell,
    render,
    displayed,
    stage,
    native,
    switchClock,
    ...workspace
  } = await openWorkspace(guide, width);
  const show = async () => workspace.show(await draw());

  try {
    shell.write("Arrival board\n" + "completed\n".repeat(30));
    shell.begin("");
    let current = await show();
    async function pick(label: string) {
      await choose(current.display, label);
      current = await show();
    }
    let turn = 0;
    let count = 0;
    async function recordResponse() {
      turn++;
      const usage = {
        input_tokens: 23,
        output_tokens: 9,
        cache_creation_input_tokens: 0,
        cache_read_input_tokens: 0,
      };
      count += usage.input_tokens + usage.output_tokens;
      guide.record([
        {
          at: Date.now(),
          kind: "response",
          usage,
          calls: [{ id: "t" + turn, name: "Test" }],
          message: "m" + turn,
          request: "r" + turn,
        },
      ]);
      guide.record([{ at: Date.now(), kind: "result", ids: ["t" + turn] }]);
      const tokens = count + " tokens";
      console.info("waiting until the live bar draws " + tokens);
      for (;;) {
        current = await show();
        if (
          current.display.lines
            .flat()
            .flatMap((c) => c.runs)
            .map((r) => r.text)
            .join("")
            .includes(tokens)
        )
          return tokens;
      }
    }
    const bar = links.querySelector<HTMLElement>(".bar")!;
    for (const label of [
      "🍫",
      ...paths.startup,
      "startup",
      "Type In · reverse",
      "▶ Preview",
    ])
      await pick(label);
    if (!bar.textContent?.includes("█▓") || bar.textContent.includes("startup"))
      throw Error("Look did not type the current bar after closing its menu");
    console.info("waiting until the live bar draws the 🍫 menu again");
    while (
      !current.display.lines
        .flat()
        .some((cell) => cell.link?.label.includes("🍫"))
    ) {
      await nextFrame();
      current = await show();
    }
    // The Shatter preview, opened from its menu path. It mounts its stage after the bar.
    const openShatterPreview = async (): Promise<HTMLElement> => {
      for (const label of ["🍫", ...paths.switch, "switch", "Shatter", "▶ Preview"])
        await pick(label);
      return bar.nextElementSibling as HTMLElement;
    };
    const shatter = await openShatterPreview();
    if (!shatter?.inert || !shatter.textContent?.includes("Oslo"))
      throw Error("Look did not exercise the selected transition");
    // A real click reaches the live bar before dispatching its link.
    bar.dispatchEvent(new PointerEvent("pointerdown", { bubbles: true }));
    if (shatter.isConnected || getComputedStyle(bar).opacity !== "1")
      throw Error("Input during preview did not restore the current controls");
    // The spare rows above the bar are the page, and a key goes to the document, so
    // a press outside the bar, a key, or a resize of the window also stops a preview.
    const page = bar.ownerDocument.body;
    const pressed = await openShatterPreview();
    if (!pressed?.inert)
      throw Error("The preview did not start for a press on the page");
    page.dispatchEvent(new PointerEvent("pointerdown", { bubbles: true }));
    if (pressed.isConnected)
      throw Error("A press on the page did not stop the preview");
    const keyed = await openShatterPreview();
    if (!keyed?.inert) throw Error("The preview did not start for a key");
    page.dispatchEvent(
      new KeyboardEvent("keydown", { bubbles: true, key: "x" }),
    );
    if (keyed.isConnected)
      throw Error("A key on the page did not stop the preview");
    const resized = await openShatterPreview();
    if (!resized?.inert) throw Error("The preview did not start for a resize");
    bar.ownerDocument.defaultView!.dispatchEvent(new Event("resize"));
    if (resized.isConnected)
      throw Error("A resize of the window did not stop the preview");
    // A change of the bar's own box stops a preview too: its rows moved under the stage.
    const sized = await openShatterPreview();
    if (!sized?.inert)
      throw Error("The preview did not start for a change of the bar's box");
    const padding = bar.style.paddingBottom;
    bar.style.paddingBottom = "8px";
    await until(
      "the preview to stop for a change of the bar's box",
      () => !sized.isConnected,
    );
    bar.style.paddingBottom = padding;
    for (const label of ["🍫", ...paths.switch, "switch", "Letters", "✖", "🍫", ...paths.renderer, "renderer"])
      await pick(label);
    if (current.display.switchAnimation !== "letters")
      throw Error("The next handoff retained the earlier choice");
    if (!current.display.window) throw Error("Expected a WebKit window");
    for (const name of ["juiced statusline  ", "WebKit window  "]) {
      const before = ink(native(current));
      const meter = links.querySelector<HTMLCanvasElement>(
        "canvas:not(.prism-wake)",
      );
      const pixels = meter?.toDataURL();
      if (current.display.window && !pixels)
        throw Error("Expected a live meter");
      await choose(current.display, name);
      // [LAW:no-ambient-temporal-coupling] Deliver output in the gap between
      // the choice and the first read from the new renderer.
      shell.write("Completed before " + name.trim());
      await until(
        "the terminal shows the output written before " + name.trim(),
        () => rows.textContent!.includes("Completed before " + name.trim()),
      );
      const held = stage();
      if (!held?.inert || !links.inert)
        throw Error("Failed to retain the departing " + current.renderer);
      if (!before.includes("Oslo"))
        throw Error("Station missing from the live " + current.renderer);
      const frozen = ink(
        Array.from(
          held.querySelectorAll(current.cells ? ".xterm-rows > div" : ".line"),
        ),
      );
      if (frozen !== before) {
        let at = 0;
        while (before[at] === frozen[at]) at++;
        const excerpt = (value: string) =>
          value.slice(Math.max(0, at - 30), at + 80);
        throw Error(
          "Departing " +
            current.renderer +
            " changed from " +
            excerpt(before) +
            " to " +
            excerpt(frozen),
        );
      }
      if (meter && held.querySelector("canvas")?.toDataURL() !== pixels)
        throw Error("The frozen bar lost its live meter");
      current = await show();
      const start = performance.now();
      // [LAW:no-ambient-temporal-coupling] Until the first control settles
      // the phase owns the switch's clock. It steps it a frame at a time and
      // holds it while a reading changes, so however slowly this page draws,
      // the switch cannot pass the mid-switch moment the phase reads.
      switchClock.hold();
      const play = async (ms: number) => {
        for (let played = 0; played < ms; played += 16) {
          switchClock.step(16);
          await nextFrame();
        }
      };
      if (
        !links.inert ||
        !held.isConnected ||
        getComputedStyle(links).visibility !== "hidden" ||
        getComputedStyle(rows).clipPath === "none" ||
        !rows.textContent!.includes("❯")
      )
        throw Error("Expected one drawing below the prompt");
      // Speed changes keep the same event. Half a second of quarter-speed
      // playback must not restart or finish it.
      if (state.speed === 0.25) {
        await play(500);
        // A write can replace the presentation without changing the
        // display. Changing rate must use that latest mounted viewport.
        shell.write("Results received");
        await until("the terminal shows Results received", () =>
          rows.textContent!.includes("Results received"),
        );
        if (current.cells?.project())
          throw Error("The old viewport survived a new write");
        state.speed = 0.5;
        render();
      }
      const air = held.querySelector(":scope > div > canvas")!;
      // Change a real session reading during the same event. The moving
      // face and the signed controls have to be drawn from the updated bar.
      const tokens = await recordResponse();
      if (!air.isConnected || !plain(held).includes(tokens))
        throw Error("An incoming reading missed the original event " + tokens);
      let first: HTMLButtonElement | null;
      while (
        !(first = links.querySelector<HTMLButtonElement>("button:enabled"))
      ) {
        if (!pane.hasAttribute("data-switching"))
          throw Error("The switch ended before any control settled");
        await play(16);
      }
      const unmet = Object.entries({
        "every control had settled": !links.querySelector("button:disabled"),
        "the departing bar was removed": !held.isConnected,
        "its motion layer was removed": !air.isConnected,
        "the live controls were inert": links.inert,
        "the first settled control was hidden":
          getComputedStyle(first).visibility !== "visible",
      })
        .filter(([, failed]) => failed)
        .map(([reason]) => reason);
      if (unmet.length)
        throw Error(
          "Mid-switch, at the first settled control: " + unmet.join("; "),
        );
      first.focus({ preventScroll: true });
      if (document.activeElement !== first)
        throw Error("Settled button did not receive keyboard focus");
      first.blur();
      switchClock.release();
      await until(
        "the switch ends",
        () => !pane.hasAttribute("data-switching"),
      );
      if (
        !held.isConnected ||
        !held.querySelector("canvas") ||
        held.querySelector(".grid-links") ||
        getComputedStyle(rows).clipPath !== "none" ||
        !ink(native(current)).includes("Oslo") ||
        !links.querySelector('[aria-label="Runway 22 ready"]') ||
        links.querySelector("button:disabled") ||
        performance.now() - start < 2000
      )
        throw Error(
          "Live readings and controls did not take over under the sparks",
        );
      clickReading(native(current), count, state.opened);
      // The label's real target and its Inspect fragment refer to the
      // same placement even while the cooling material crosses both.
      const runway = links.querySelector<HTMLButtonElement>(
        '[aria-label="Runway 22 ready"]',
      )!;
      runway.scrollIntoView({ block: "center", inline: "center" });
      const box = runway.getBoundingClientRect();
      state.picking = true;
      render();
      const hit = center(box);
      const inspect = hit?.closest<HTMLButtonElement>("button[data-pick]");
      if (
        !held.isConnected ||
        !inspect?.matches(":enabled") ||
        !links.contains(inspect)
      )
        throw Error(
          "Missing inspected placement under the sparks at " +
            [box.x, box.y, innerWidth, innerHeight] +
            " in " +
            current.renderer +
            " on " +
            hit?.outerHTML.slice(0, 140),
        );
      inspect.click();
      if (state.picks.at(-1)?.name !== "status")
        throw Error("Inspected a neighboring placement");
      state.picking = false;
      render();
      await until("the departing bar is removed", () => !stage());
      if (state.problem) throw Error(state.problem);
    }
    // Hold the graphical painter after it has requested a tick. The
    // renderer changes before React has replaced the original controls.
    const web = current.display;
    const schedulePaint = window.requestAnimationFrame;
    let late!: FrameRequestCallback;
    let sampled = 0;
    window.requestAnimationFrame = (callback) => {
      late = callback;
      return 0;
    };
    const closePaint = animateWindow(
      window,
      () => inkedBar(links),
      {
        ...web,
        window: {
          painted: web.window!.painted,
          nextChangeMs: () => 0,
          sample: () => {
            sampled++;
            return undefined;
          },
        },
      },
      player,
    );
    window.requestAnimationFrame = schedulePaint;
    await choose(web, "juiced statusline  ");
    late(performance.now());
    closePaint();
    if (sampled || web.current())
      throw Error("Retired graphical paint ran after the switch");
    if (!stage()) throw Error("A pending graphical tick prevented a switch");
    const outgoing = await draw();
    await choose(outgoing, "WebKit window  ");
    current = await show();
    if (
      !current.display.window ||
      links.inert ||
      stage() ||
      !links.querySelector("button:enabled")
    )
      throw Error(
        "A reversal before the terminal arrived left the bar covered",
      );

    await choose(current.display, "Oslo");
    current = await show();
    await choose(current.display, "juiced statusline  ");
    current = await show();
    if (!current.cells || current.display.transitions || stage() || links.inert)
      throw Error("Disabled transitions must hand over directly");
    clickReading(native(current), count, state.opened);
    // The surface stays current across both readings. Its lifetime
    // alone cannot tell a stale link from the newly painted one.
    const previous = current;
    const oldLink = previous.display.lines
      .flat()
      .find((cell) => cell.link?.label === count + " tokens")?.link;
    if (!oldLink) throw Error("Missing outgoing token link");
    await recordResponse();
    clickReading(native(current), count, state.opened);
    if (!previous.display.current())
      throw Error("Expected a change on the same renderer");
    // A request no pointer made, so only the retired drawing can refuse it.
    const typed = {
      currentTarget: document.body,
      nativeEvent: new MouseEvent("click"),
    };
    player.activate(previous, oldLink, typed);
    if (state.opened.length || !state.problem.includes("bar changed"))
      throw Error("A retired target was not refused");
    state.problem = "";
    player.activate(
      previous,
      () => {
        throw Error("Inspected a retired reading");
      },
      typed,
    );
    if (!state.problem.includes("bar changed"))
      throw Error("A retired Inspect target was dropped silently");
    state.problem = "";

    const menu = links.querySelector<HTMLButtonElement>(
      "button[data-action]:enabled",
    )!;
    menu.focus({ preventScroll: true });
    if (!state.hover || state.hover !== menu.dataset.action)
      throw Error("Focus missed the live menu");
    player.hover(previous, { hover: null });
    if (!state.hover)
      throw Error("A retired control cleared the current hover");

    // [LAW:behavior-not-structure] The live menu has two Oslo controls
    // for the same action. Only the one under the pointer gets the tint.
    const twins = links.querySelectorAll<HTMLButtonElement>('button[data-action="disableFade"]:enabled');
    const oslo = twins[1];
    if (!oslo) throw Error("Expected two Oslo controls");
    await mouse({ type: "mouseMoved", ...aimAt(oslo) });
    const opacity = (button: Element) => {
      const tint = getComputedStyle(button, "::before");
      return tint.content === "none" ? 0 : Number(tint.opacity);
    };
    const hover = opacity(oslo);
    if (state.hover !== "disableFade" || state.mouseDown || !hover || opacity(twins[0]!))
      throw Error("The menu and its hovered control disagree");
    // Dispatch just the press and lift so no click closes the menu.
    const point = { bubbles: true, pointerType: "mouse", pointerId: 1, isPrimary: true };
    oslo.dispatchEvent(new PointerEvent("pointerdown", point));
    if (!state.mouseDown || opacity(oslo) <= hover)
      throw Error("The held menu control missed its press");
    oslo.dispatchEvent(new PointerEvent("pointerup", point));
    if (state.mouseDown || opacity(oslo) !== hover)
      throw Error("The menu control still looks pressed after release");
    oslo.dispatchEvent(new PointerEvent("pointerdown", point));
    oslo.dispatchEvent(new PointerEvent("pointercancel", point));
    if (state.mouseDown || opacity(oslo))
      throw Error("The menu control kept its pointer feedback after cancellation");

    // [LAW:no-ambient-temporal-coupling] Hold browser paint while two
    // terminal writes finish. Only the last viewport can be presented.
    const resume = Promise.withResolvers<void>();
    const schedule = window.requestAnimationFrame;
    window.requestAnimationFrame = (callback) =>
      schedule((t) => {
        void resume.promise.then(() => callback(t));
      });
    async function deliver() {
      const written = Promise.withResolvers<void>();
      const display = { ...current.display, commit: () => written.resolve() };
      shell.draw({ display, time: null, width }, false, width);
      await awaited("xterm commits the held write", written.promise);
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
    const finish = await awaited(
      "xterm yields after parsing the footer",
      caret.promise,
    );
    window.requestAnimationFrame = schedule;
    resume.resolve();
    await until("the terminal shows Gate reopened", () =>
      rows.textContent!.includes("Gate reopened"),
    );
    if (links.childElementCount || current.cells.project())
      throw Error("The previous targets outlived a parsed replacement");
    if (state.hover !== null)
      throw Error("The hover outlived its withdrawn control");
    const last = deliver();
    finish();
    await displayed(await last);
    if (!rows.textContent!.includes("Gate reopened") || current.cells.project())
      throw Error(
        "Late paint lost the transcript or left the old capture active",
      );
  } finally {
    workspace.close();
  }
}
