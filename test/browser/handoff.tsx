import { Terminal } from "@xterm/xterm";
import type { Display, Guide } from "../../site/guide-api";
import {
  aimAt, awaited, click, key, mouse, pageBounds, panelDocument, panelOf,
  readPixels, shownOf, surfaceOf, until,
} from "./runner";
import { middle, openWorkspace } from "./workspace";

const origin = "https://example.org/";
// xterm uses nonbreaking spaces for underlined links. Preserve text offsets.
const plain = (row: Element) => row.textContent!.replaceAll("\u00a0", " ");

// [LAW:behavior-not-structure] Aim at the first digit in the drawing.
// Starting at the button would also pass with a misplaced hit region.
function firstDigit(rows: Element[], count: number) {
  for (const row of rows) {
    const reading = /\b[\d,]+ tokens\b/.exec(plain(row));
    if (!reading) continue;
    if (reading[0] !== count + " tokens")
      throw Error("Unexpected reading " + reading[0]);
    let offset = reading.index;
    const walker = row.ownerDocument.createTreeWalker(row, NodeFilter.SHOW_TEXT);
    for (let node = walker.nextNode(); node; node = walker.nextNode()) {
      const length = node.nodeValue!.length;
      if (offset >= length) {
        offset -= length;
        continue;
      }
      const digit = row.ownerDocument.createRange();
      digit.setStart(node, offset);
      digit.setEnd(node, offset + 1);
      return digit;
    }
  }
  throw Error("Missing painted reading " + count + " tokens");
}

function readingAt(rows: Element[], count: number) {
  const digit = firstDigit(rows, count);
  const parent = digit.startContainer.parentElement!;
  parent.scrollIntoView({ block: "center", inline: "center" });
  const at = middle(digit.getBoundingClientRect());
  const page = pageBounds(parent);
  const local = parent.getBoundingClientRect();
  return { x: page.x + at.x - local.x, y: page.y + at.y - local.y };
}

async function clickReading(rows: Element[], count: number, opened: string[]) {
  await click(readingAt(rows, count));
  await until(count + " tokens to open", () => opened.length > 0);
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
        effect: "none",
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
    if (!action) throw Error("Missing menu choice " + name + " in " + shownOf(display));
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
    ...workspace
  } = await openWorkspace(guide, width);
  const show = async () => workspace.show(await draw());

  try {
    shell.write("Arrival board\n" + "completed\n".repeat(30));
    shell.begin("");
    let current = await show();
    const switching = () => pane.hasAttribute("data-switching");
    const panel = () => panelDocument(links);
    const controls = () => current.cells ? links : panelOf(links);
    const ready = async () => {
      await until("the live " + current.renderer + " bar", () => {
        if (state.problem) throw Error(state.problem);
        if (switching() || stage()) return false;
        if (!current.cells && !panel()?.querySelector('main[data-phase="live"] canvas[data-motion-view]')) return false;
        return !!controls().querySelector('button[aria-label="Runway 22 ready"]:enabled');
      });
    };
    await ready();
    // Navigate the real configuration, publishing the selected preview
    // separately from the menu Shatter exercises in the startup phase.
    async function select(...path: string[]) {
      let display = current.display;
      for (const label of path) {
        await choose(display, label);
        display = await draw();
      }
      current = await workspace.show(display);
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
        if (shownOf(current.display).includes(tokens)) return tokens;
      }
    }
    await select("🍫", ...paths.startup, "startup", "Type In · reverse", "▶ Preview");
    const text = () => panelOf(links).querySelector(".controls")!.textContent!;
    await until("Look to type in the project bar", () => text().includes("█▓"));
    if (text().includes("startup")) throw Error("The startup preview left its menu open");
    await until("the preview to finish", () => text().includes("Oslo") && text().includes("🍫"));
    current = await show();
    await select("🍫", ...paths.switch, "switch", "Shatter", "▶ Preview");
    await until("Look to preview Shatter", () => !!stage());
    const preview = stage()!;
    const first = readPixels(preview).data;
    await until("the selected Shatter preview to move", () =>
      readPixels(preview).data.some((value, i) => value !== first[i]));
    // A press in empty space interrupts the preview without choosing an action.
    const frame = links.querySelector("iframe")!;
    frame.scrollIntoView({ block: "center", inline: "center" });
    const box = frame.getBoundingClientRect();
    await click({ x: box.right - 2, y: box.bottom - 2 });
    await ready();
    if (preview.isConnected || state.activated.length || state.opened.length)
      throw Error("Interrupting the preview did not restore the live bar");

    const switchMenu = (choice: "Letters" | "Off") =>
      ["🍫", ...paths.switch, "switch", choice, "✖", "🍫", ...paths.renderer, "renderer"];
    await select(...switchMenu("Letters"));
    if (current.display.switchAnimation !== "letters")
      throw Error("The next handoff retained the earlier choice");
    await until("the renderer menu", () => text().includes("juiced statusline"));
    await ready();
    for (const name of ["juiced statusline", "WebKit window"]) {
      if (!native(current).some(row => plain(row).includes("Oslo")))
        throw Error("Station missing from the live " + current.renderer);
      await choose(current.display, name);
      // [LAW:no-ambient-temporal-coupling] Deliver output in the gap
      // between the choice and the first frame from the new renderer.
      const line = "Completed before " + name;
      shell.write(line);
      await until("the terminal to show " + line, () => rows.textContent!.includes(line));

      current = await show();
      await until("the panel handoff to " + name, () => {
        if (state.problem) throw Error(state.problem);
        const canvas = panel()?.querySelector<HTMLCanvasElement>("canvas[data-motion-view]");
        return switching() && !!canvas && readPixels(canvas).data.some(value => value !== 0);
      });
      if (getComputedStyle(rows).clipPath === "none" || !rows.textContent!.includes("❯"))
        throw Error("Expected one drawing below the prompt during the handoff");
      // Check that real pixels move, even when a transcript write and an
      // updated signed target arrive before the switch has completed.
      const pixels = () => {
        const canvas = surfaceOf(links);
        const visible = { visibilityProperty: true, opacityProperty: true };
        if (!frame.checkVisibility(visible) || !canvas.checkVisibility(visible))
          throw Error("The terminal write hid the handoff to " + name +
            " (panel visible " + frame.checkVisibility(visible) + ", drawing visible " + canvas.checkVisibility(visible) + ")");
        return readPixels(canvas).data;
      };
      const start = pixels();
      await until("the letters to move", () => {
        if (!switching()) throw Error("No animated handoff to " + name);
        return pixels().some((value, i) => value !== start[i]);
      });
      state.speed = 0.5;
      render();
      const tokens = await recordResponse();
      await ready();
      if (getComputedStyle(rows).clipPath !== "none" || !native(current).some(row => plain(row).includes(tokens)))
        throw Error("The incoming " + name + " lost " + tokens + " or remained covered");
      await clickReading(native(current), count, state.opened);

      const runway = controls().querySelector<HTMLButtonElement>('[aria-label="Runway 22 ready"]')!;
      const at = aimAt(runway);
      state.picking = true;
      render();
      await until("Inspect on " + name, () => !!controls().querySelector('button[data-pick="status"]:enabled'));
      await click(at);
      await until("the clicked placement", () => state.picks.length > 0 || state.opened.length > 0);
      if (state.picks.pop()?.name !== "status" || state.opened.length)
        throw Error("Inspected a neighboring placement or opened the link");
      state.picking = false;
      render();
      await ready();
    }

    // Reverse before the terminal has offered the panel a destination.
    const web = current.display;
    await choose(web, "juiced statusline");
    if (web.current()) throw Error("A departing WebKit bar retained its controls");
    await choose(await draw(), "WebKit window");
    current = await show();
    if (!current.display.window) throw Error("The reversal did not return to WebKit");
    await ready();
    await clickReading(native(current), count, state.opened);

    // Switching Off releases the borrowed panel as soon as xterm has
    // the drawing, even while both renderers still allow transitions.
    await select("✖", ...switchMenu("Off"));
    await ready();
    for (const name of ["juiced statusline", "WebKit window"]) {
      await select(name);
      await ready();
      if (current.display.switchAnimation !== "off" || !current.display.transitions ||
          !!current.cells !== (name === "juiced statusline"))
        throw Error("Switch Off did not reach " + name + " with transitions enabled");
      if (current.cells && (frame.checkVisibility() || getComputedStyle(rows).clipPath !== "none"))
        throw Error("The panel still covered the terminal with Switch Off");
      await clickReading(native(current), count, state.opened);
    }

    await select("✖", ...switchMenu("Letters"));
    await ready();
    await select("Oslo", "juiced statusline");
    if (!current.cells || current.display.transitions || switching() || stage())
      throw Error("Disabled transitions must hand over directly");
    await ready();
    await clickReading(native(current), count, state.opened);

    // Only the current drawing owns the token link. Replace the reading
    // during a press, while the enclosing renderer stays current.
    const previous = current;
    const held = readingAt(native(previous), count);
    await mouse({ type: "mousePressed", ...held, button: "left", buttons: 1, clickCount: 1 });
    await recordResponse();
    await mouse({ type: "mouseReleased", ...held, button: "left", buttons: 0, clickCount: 1 });
    if (!previous.display.current() || previous.current() || state.opened.length)
      throw Error("The old token link survived an update to the same renderer");
    await clickReading(native(current), count, state.opened);

    const menu = links.querySelector<HTMLButtonElement>(
      "button[data-action]:enabled",
    )!;
    await mouse({ type: "mouseMoved", ...middle(rows.getBoundingClientRect()) });
    menu.focus({ preventScroll: true });
    await key("Tab");
    const focused = links.querySelector<HTMLButtonElement>("button:focus-visible");
    if (!state.hover || state.hover !== focused?.dataset.action)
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
    const at = aimAt(oslo);
    await mouse({ type: "mousePressed", ...at, button: "left", buttons: 1, clickCount: 1 });
    if (!state.mouseDown || opacity(oslo) <= hover)
      throw Error("The held menu control missed its press");
    const outside = middle(rows.getBoundingClientRect());
    await mouse({ type: "mouseMoved", ...outside, button: "left", buttons: 1 });
    await mouse({ type: "mouseReleased", ...outside, button: "left", buttons: 0, clickCount: 1 });
    if (state.mouseDown || opacity(oslo))
      throw Error("The menu control retained its feedback after dragging away");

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
    if (links.querySelector("button:enabled") || current.current())
      throw Error("The previous targets outlived a parsed replacement");
    if (state.hover !== null)
      throw Error("The hover outlived its withdrawn control");
    const last = deliver();
    finish();
    await displayed(await last);
    if (!rows.textContent!.includes("Gate reopened") || current.current())
      throw Error(
        "Late paint lost the transcript or left the old links active",
      );
  } finally {
    workspace.close();
  }
}
