import { defaultProject, projects } from "../../examples/plugins/service/projects.mjs";
import { centre, click, drag, fail, handClock, key, mouse, named, pageBounds, panelDocument, panelOf, pickOnBar, press, shatterOf, surfaceOf, typed, until, type Point } from "./runner";

// The phase runs on the built homepage, which boots itself, so it reads the
// page only through its DOM and moves it through the browser's trusted
// input, except for the two steps marked as exceptions where they happen.

const whole = (value: number) => Math.abs(value - Math.round(value)) < 0.05;
const notice = () => document.getElementById("notice")!;

const covers = (element: Element, { x, y }: Point) => {
  const box = pageBounds(element);
  return element.isConnected && box.left <= x && x <= box.right && box.top <= y && y <= box.bottom;
};
const near = (a: Point, b: Point) => Math.abs(a.x - b.x) <= 1 && Math.abs(a.y - b.y) <= 1;
const spot = ({ x, y }: Point) => `${Math.round(x)}, ${Math.round(y)}`;

// A choice in a select, as the browser reports it to the page.
// [LAW:verifiable-goals] exception: set and announced, not chosen by trusted
// keys, since a native select's keys differ between platforms; the font
// change is a context here, and what it leaves the bar is what is proven.
function choose(select: HTMLSelectElement, value: string) {
  select.value = value;
  if (select.selectedOptions[0]?.value !== value) throw Error(`The font size has no option ${JSON.stringify(value)}`);
  select.dispatchEvent(new Event("change", { bubbles: true }));
}

// [LAW:verifiable-goals] The Afterglow page, as a visitor opens it, keeps
// its bar an instrument through everything around it: the tutorial's cards,
// an Inspect pick and a font change, maximizing the site and returning by
// the green light or by Escape, dragging the floating terminal by its grip,
// and minimizing the floating terminal and the project. After each, the bar
// lies on the rows the terminal reserves for it now, every control it shows
// is visible and is what a press at its centre reaches, a pointer's click
// and the keyboard each run its action, and it is the same session with the
// draft the visitor typed. A minimized window answers a press only on its
// title strip.
export async function afterglow() {
  await until("the workspace", () => !!document.querySelector("dialog.lab"));
  const lab = document.querySelector<HTMLDialogElement>("dialog.lab")!;
  const launch = () => lab.querySelector<HTMLButtonElement>(".launch button:enabled");
  function panelSpace() {
    const frame = lab.querySelector<HTMLIFrameElement>("iframe.candybar:not([hidden])");
    if (frame && (!frame.clientWidth || !frame.clientHeight))
      throw fail("The workspace opened the panel without room to paint it");
  }
  await until("the launch button", () => {
    panelSpace();
    return !!launch();
  });
  // [LAW:verifiable-goals] The picker opens on the default project, and the
  // project the visitor picks is the one the session works on.
  const picked = () => lab.querySelector<HTMLInputElement>('.launch input[name="project"]:checked')?.value;
  if (picked() !== defaultProject.id) throw fail(`The picker opened on ${picked()}, not ${defaultProject.id}`);
  const chosen = projects.find(project => project !== defaultProject)!;
  await press(lab.querySelector(`.launch input[name="project"][value="${chosen.id}"]`)!.closest("label")!);
  await until(`${chosen.title} to be picked`, () => picked() === chosen.id);
  await press(launch()!);
  await until("the launch screen to give way to the workspace", () => !lab.querySelector(".launch"));
  const opening = () => lab.querySelector(".xterm .xterm-rows")?.textContent ?? "";
  await until(`${chosen.title}'s title in the terminal`, () => opening().includes("Qwen · " + chosen.title));
  const shell = lab.querySelector(".agent-shell")!;
  const controls = () => Array.from(panelDocument(shell)?.querySelectorAll<HTMLButtonElement>(".row button:enabled:not([data-pick])") ?? []);
  const barText = () => panelDocument(shell)?.querySelector(".controls")?.textContent ?? "";
  const isHealth = (control: Element) => control.textContent!.includes("/health");
  const isProbe = (control: Element) => control.getAttribute("aria-label") === "↻";
  const isClose = (control: Element) => control.getAttribute("aria-label") === "✕";
  const health = () => controls().find(isHealth);
  await until("the /health control after launch", () => {
    panelSpace();
    return !!health();
  });

  // Everything the page tells the visitor, in order. An activation tells its
  // outcome there, a refusal included, and a notice that clears itself
  // tells nothing, so a press is judged by what it told after it. Each tell
  // replaces the notice's text with a new text node, so two tells in one
  // task are two entries here, not one.
  const told: string[] = [];
  new MutationObserver(records => {
    for (const node of records.flatMap(record => Array.from(record.addedNodes)))
      if (node.nodeType === Node.TEXT_NODE) {
        told.push(node.textContent!);
        console.info("the page told " + node.textContent);
      }
  }).observe(notice(), { childList: true });
  const activations = () => told.filter(text => text.startsWith("Activated "));

  // The visitor's draft waits in the prompt through every context.
  const terminal = lab.querySelector(".xterm")!;
  const draft = "keep this draft";
  await until("the prompt to take focus", () => terminal.contains(document.activeElement));
  await typed(draft);
  await until("the draft in the prompt", () => terminal.querySelector(".xterm-rows")!.textContent!.includes(draft));

  // [LAW:behavior-not-structure] Motion takes pointer-down on its canvas.
  // Derive the expected activation independently from the label covering
  // the press at delivery. Enter instead clicks the focused control.
  type Landing = { at: Point; reached: Element | null; covered: boolean };
  let aim: { control: Element; at: Point } | undefined;
  let landing: Landing | undefined;
  const expected: string[] = [];
  function receive(at: Point, reached: Element | null, label = reached?.getAttribute("aria-label")) {
    if (label) expected.push("Activated " + label);
    landing = { at, reached, covered: !!aim && covers(aim.control, aim.at) };
  }
  function accounted(when: string) {
    const ran = activations();
    if (ran.length !== expected.length || ran.some((text, i) => text !== expected[i]))
      throw fail(`${when}, clicks on ${JSON.stringify(expected.slice(-3))} ran ${JSON.stringify(ran.slice(-3))}; the page last told ${JSON.stringify(told.slice(-4))}`);
  }
  // [LAW:no-ambient-temporal-coupling] A later press still catches an
  // extra notice from an earlier one. A move can put the same coordinates
  // back in the parent page between aiming and pressing.
  async function landed(
    what: string,
    act: () => Promise<unknown>,
    gone = () => false,
    paintedLabel?: string,
  ): Promise<Landing | undefined> {
    landing = undefined;
    const child = panelOf(shell).defaultView!;
    let input: MouseEvent | undefined;
    let hover: string | undefined;
    const listeners = new AbortController();
    const options = { capture: true, signal: listeners.signal };
    window.addEventListener("pointerdown", event => receive({ x: event.clientX, y: event.clientY }, null), options);
    child.addEventListener("pointerdown", event => {
      input = event;
      const feedback = child.document.querySelector("[data-pointer-feedback]");
      hover = feedback ? spot(centre(feedback)) : "none";
      const frame = child.frameElement!;
      const box = frame.getBoundingClientRect();
      const at = { x: box.left + frame.clientLeft + event.clientX, y: box.top + frame.clientTop + event.clientY };
      receive(at, controls().find(button => covers(button, at)) ?? null, paintedLabel);
    }, options);
    child.addEventListener("click", event => {
      if (event.detail) return;
      input = event;
      receive({ x: 0, y: 0 }, (event.target as Element).closest("button:enabled"));
    }, options);
    try {
      await act();
      await until(`${what} to reach the page`, () => !!landing || gone());
      // An unclaimed press can no longer activate the button. Fail on
      // that input instead of waiting for a notice that cannot arrive.
      if (input && !input.defaultPrevented)
        accounted(what + " was ignored by " + named(input.target as Element) + (aim ? " at " + spot(aim.at) + ", hover at " + hover : ""));
      await until(`${what} to tell its outcome`, () => activations().length >= expected.length);
      accounted("After " + what);
      return landing;
    } finally {
      listeners.abort();
    }
  }

  const ready = (is: (control: Element) => boolean) =>
    !shatterOf(shell) && !!panelDocument(shell)?.querySelector('main[data-phase="live"] canvas[data-motion-view]') &&
    controls().some(is);

  // [LAW:no-ambient-temporal-coupling] Hold the panel's next paint as
  // Chrome moves over ↻. A user can press the highlighted button before
  // the hover refit reaches the display. The first press must still work.
  async function withPanelPaintHeld(action: (pending: () => number) => Promise<void>) {
    const child = panelOf(shell).defaultView!;
    const { requestAnimationFrame, cancelAnimationFrame } = child;
    const hand = handClock(child.performance.now());
    child.requestAnimationFrame = tick => -hand.clock.requestAnimationFrame(() => tick(hand.now()));
    child.cancelAnimationFrame = id => id < 0 ? hand.clock.cancelAnimationFrame(-id) : cancelAnimationFrame.call(child, id);
    try {
      await action(hand.pending);
    } finally {
      Object.assign(child, { requestAnimationFrame, cancelAnimationFrame });
      hand.turn(child.performance.now() - hand.now());
    }
  }

  async function duringHover(at: Point) {
    const child = panelOf(shell).defaultView!;
    await withPanelPaintHeld(async pending => {
      await mouse({ type: "mouseMoved", ...at });
      await until("the probe highlighted with its hover paint still pending", () => {
        const mark = child.document.querySelector("[data-pointer-feedback]");
        return !!mark && covers(mark, at) && pending() > 0;
      });
      await mouse({ type: "mousePressed", ...at, button: "left", buttons: 1, clickCount: 1 });
      await mouse({ type: "mouseReleased", ...at, button: "left", buttons: 0, clickCount: 1 });
    });
  }

  function paintedPoint(button: Element) {
    const child = button.ownerDocument;
    const at = centre(button);
    const local = button.getBoundingClientRect();
    const frame = child.defaultView!.frameElement;
    const above = document.elementFromPoint(at.x, at.y);
    const under = child.elementFromPoint(local.x + local.width / 2, local.y + local.height / 2);
    if (frame && above === frame && under?.matches("canvas[data-motion-view]")) return { at };
    return {
      blocked: {
        at: spot(at),
        above: named(above),
        window: above?.closest(".project-window, .session-window")?.className,
        under: named(under),
        frame: frame?.getBoundingClientRect().toJSON(),
        terminalScroll: shell.scrollTop,
        pageScroll: scrollY,
      },
    };
  }

  const fullBar = () => until("the full bar to return after closing the text panel", () => {
    const shown = barText();
    return !shown.includes("GET /health") && shown.includes("Boot ·") && !!health();
  });

  // [LAW:no-ambient-temporal-coupling] The bar moves while it is pressed:
  // when a label widens, the bar wraps onto another line and the controls
  // above the wrap shift a row. A click aimed just before that redraw
  // reaches what the bar drew at the aim, and the page is right to run it.
  // So a pointer's click must land on its aim, and may reach something other
  // than the control aimed at only when that control no longer covered the
  // aim as the click arrived; the phase then aims again, until a click
  // reaches the control. A re-wrap can remount the control where it was, so
  // the control is known by what it is, not by its element. A step may
  // move the bar on the first attempt. Return how many clicks it displaced.
  async function clicked(what: string, is: (control: Element) => boolean, first: (at: Point) => Promise<unknown> = click) {
    for (let displaced = 0; ; displaced++) {
      let target: { control: Element; at: Point } | undefined;
      let scrolled: Element | undefined;
      const blocked = new Set<string>();
      // Font changes can move the iframe again between two presses.
      // Scroll to an offscreen label once, then wait for its painted aim.
      await until(what + " to have a painted target", () => {
        if (!ready(is)) return false;
        const control = controls().find(is)!;
        const { at, blocked: obstruction } = paintedPoint(control);
        if (at) {
          target = { control, at };
          return true;
        }
        const detail = JSON.stringify(obstruction);
        if (blocked.size < 4 && !blocked.has(detail)) {
          blocked.add(detail);
          console.info(`${what} cannot yet reach the canvas: ${detail}`);
        }
        if (scrolled !== control) {
          scrolled = control;
          control.scrollIntoView({ block: "nearest", inline: "nearest" });
        }
        return false;
      });
      const { control: aimed, at } = target!;
      const panelWasOpen = controls().some(isClose);
      aim = target;
      const press = displaced ? click : first;
      const { at: arrived, reached, covered } = (await landed(what, () => press(at)))!;
      aim = undefined;
      if (!near(arrived, at)) throw fail(`${what} aimed at ${spot(at)} and landed at ${spot(arrived)}`);
      if (reached && is(reached)) return displaced;
      if (covered) throw fail(`${what} reached ${named(reached)} while ${named(aimed)} covered its aim`);
      console.info(`${what} reached ${named(reached)}: the bar moved ${named(aimed)} off its aim`);
      // A refit can put /health under a press aimed at ↻. Its detail panel
      // can then put the header behind the floating project. Undo that
      // activation by keyboard before aiming at the full bar again.
      if (!panelWasOpen && reached && isHealth(reached)) {
        await entered("closing the displaced click's /health panel", isClose);
        await fullBar();
      }
    }
  }
  // The keyboard's twin: Enter on the control holding focus. A redraw that
  // remounts the control drops its focus, and Enter then reaches no control,
  // so the phase gives focus again.
  async function entered(what: string, is: (control: Element) => boolean) {
    for (;;) {
      await until(what + " to be ready", () => ready(is));
      const control = controls().find(is)!;
      // [LAW:verifiable-goals] exception: focus is given, not reached by Tab,
      // since the terminal keeps Tab; the trusted Enter is what is proven.
      control.focus();
      if (control.ownerDocument.activeElement !== control) throw fail(`${what}: focus did not reach ${named(control)}`);
      const reached = await landed(what, () => key("Enter"), () => control.ownerDocument.activeElement !== control);
      if (!reached) {
        console.info(`${what}: the bar remounted ${named(control)} and took its focus`);
        continue;
      }
      if (!reached.reached || !is(reached.reached)) throw fail(`${what} reached ${named(reached.reached)}`);
      return;
    }
  }

  // [LAW:one-source-of-truth] Where the bar belongs is where the terminal
  // reserves it now: whole rows of its current screen, at its current row
  // pitch, with no terminal text under them. A bar a layout change left
  // where it was still lies over the terminal and is still topmost at its
  // own centre, so only the terminal's own geometry can tell it is stale.
  // And the terminal is current only once it draws in its pane's font and
  // fills the pane. The pane follows the page's layout and font at once; the
  // terminal takes them at its next paint, and the bar after it. Until then
  // the old terminal and its bar still agree with each other.
  const host = shell.querySelector<HTMLElement>(".shell-host")!;
  const rows = () => Array.from(shell.querySelectorAll(".xterm-rows > div"));
  const screen = () => shell.querySelector(".xterm-screen")!.getBoundingClientRect();
  // As xterm's fit sizes it: whole rows, less than one row short of the pane.
  function unfitted() {
    const drawn = getComputedStyle(shell.querySelector(".xterm-rows")!).fontSize;
    const font = getComputedStyle(host).fontSize;
    if (drawn !== font) return `The terminal draws at ${drawn} in a pane set to ${font}`;
    if (!rows().length) return "The terminal draws no rows";
    const { height } = screen();
    const pitch = height / rows().length;
    const xterm = getComputedStyle(shell.querySelector(".xterm")!);
    const pane = parseFloat(getComputedStyle(host).height) - parseFloat(xterm.paddingTop) - parseFloat(xterm.paddingBottom);
    return height > pane + 0.5 || pane - height >= pitch
      ? `The terminal's ${rows().length} rows of ${pitch.toFixed(2)} px do not fill its ${pane.toFixed(1)} px pane`
      : "";
  }
  function misplaced() {
    const bar = shell.querySelector(":scope > .grid-links");
    if (!bar) return "The terminal shows no bar";
    const unfit = unfitted();
    if (unfit) return unfit;
    const terminalRows = rows();
    const { top, left, width, height } = screen();
    const pitch = height / terminalRows.length;
    const box = bar.getBoundingClientRect();
    const lineHeight = parseFloat(getComputedStyle(bar).lineHeight);
    const first = (box.top - top) / pitch;
    const count = box.height / pitch;
    if (Math.abs(box.left - left) > 1 || Math.abs(box.width - width) > 1 || !(Math.abs(lineHeight - pitch) <= 0.5) ||
        !whole(first) || !whole(count) || Math.round(count) < 1 || Math.round(first) < 0 || Math.round(first + count) > terminalRows.length)
      return `The bar at ${Math.round(box.left)},${Math.round(box.top)} ${Math.round(box.width)}×${Math.round(box.height)} in ${lineHeight} px lines ` +
        `is not on the terminal's ${terminalRows.length} rows of ${pitch.toFixed(2)} px at ${Math.round(left)},${Math.round(top)} ${Math.round(width)} wide`;
    const ink = terminalRows.slice(Math.round(first), Math.round(first + count)).find(row => row.textContent!.trim());
    if (ink) return `The bar lies over the terminal's text ${JSON.stringify(ink.textContent!.trim().slice(0, 40))}`;
    if (!health()) return "The bar shows no /health control";
    if (shatterOf(shell)) return "Shatter still covers the bar";
    const canvas = surfaceOf(shell);
    const frame = canvas.ownerDocument.defaultView!.frameElement!;
    const area = frame.getBoundingClientRect();
    if (Math.abs(area.width - box.width) > 1 || Math.abs(area.height - box.height) > 1)
      return `The terminal reserved ${box.width}×${box.height} px for a panel of ${area.width}×${area.height} px`;
    const visible = { opacityProperty: true, visibilityProperty: true };
    if (!frame.checkVisibility(visible) || !canvas.checkVisibility(visible)) return "The WebKit bar is hidden";
    for (const button of controls()) {
      const { x, y } = centre(button);
      const hit = document.elementFromPoint(x, y);
      if (hit !== frame) return `${named(button)} is under ${named(hit)}`;
      const box = button.getBoundingClientRect();
      const inside = button.ownerDocument.elementFromPoint(box.x + box.width / 2, box.y + box.height / 2);
      if (inside !== canvas) return `${named(button)} is under ${named(inside)} in the panel`;
    }
    return "";
  }

  async function operable(context: string, first?: (at: Point) => Promise<unknown>) {
    // The visitor looks at the foot of the terminal, where its bar is.
    shell.scrollIntoView({ block: "end", inline: "nearest" });
    let miss = "";
    await until(`the bar on the terminal's rows with every control topmost ${context}`, () => {
      const now = misplaced();
      if (now && now !== miss) console.info(now);
      miss = now;
      return !now;
    });
    await clicked(`a click on /health ↻ ${context}`, isProbe, first);
    await entered(`Enter on /health ↻ ${context}`, isProbe);
    const terminals = lab.querySelectorAll(".xterm");
    if (terminals.length !== 1 || terminals[0] !== terminal || lab.querySelector(".launch")) throw fail("The session was replaced " + context);
    if (!terminal.querySelector(".xterm-rows")!.textContent!.includes(draft)) throw fail("The draft was lost " + context);
    if (terminal.querySelector(".xterm-rows")!.textContent!.includes("GET /health"))
      throw fail("Clicking /health printed into the terminal " + context);
  }

  // A minimized window answers a press only on its title strip: where its
  // contents and its bar's controls were, a press reaches what lies beneath.
  // What stays in view while it is folded is checked by `folded`.
  // [LAW:no-silent-failure] The points are measured with the fold button
  // already in view, so pressing it scrolls nothing, and a point off the
  // screen fails: it would test nothing.
  async function minimized(frame: Element, context: string, folded: () => Promise<void>) {
    const fold = frame.querySelector<HTMLButtonElement>(".fold-window")!;
    fold.scrollIntoView({ block: "nearest", inline: "nearest" });
    const contents = Array.from(frame.children).filter(child => !child.matches(".window-bar"));
    const left = [...controls().filter(button => frame.contains(button.ownerDocument.defaultView!.frameElement)), ...contents].map(centre);
    await press(fold);
    await until(context, () => fold.getAttribute("aria-expanded") === "false");
    for (const { x, y } of left) {
      const hit = document.elementFromPoint(x, y);
      if (!hit) throw fail(`${context} left a point to test off the screen at ${Math.round(x)}, ${Math.round(y)}`);
      if (frame.contains(hit) && !hit.closest(".window-bar"))
        throw fail(`${context} left ${named(hit)} to press at ${Math.round(x)}, ${Math.round(y)}`);
    }
    await folded();
    await press(fold);
    await until(context + " restored", () => fold.getAttribute("aria-expanded") === "true");
  }

  await operable("after launch", duringHover);
  await clicked("opening the /health text panel", isHealth);
  await until("the /health triggering segment above its textPanel inside Candybar", () => {
    const shown = barText();
    return (
      shown.includes("/health") &&
      shown.includes("↻") &&
      !shown.includes("Boot ·") &&
      shown.includes("GET /health") &&
      shown.includes("copy") &&
      shown.includes("✕")
    );
  });
  // Triggering segment's inline ↻ stays operable above the open textPanel.
  await clicked("probing /health from the header above its text panel", isProbe);
  if (terminal.querySelector(".xterm-rows")!.textContent!.includes("GET /health"))
    throw fail("Opening /health text panel printed into the terminal");
  await clicked("closing the /health text panel", isClose);
  await fullBar();
  // The bar moves under a press: between the aim and the click the page
  // scrolls the terminal's row above the bar under the aim, as a wrap moves
  // the bar, so the click reaches no bar action and the phase must aim again.
  const moved = await clicked("a click on /health ↻ as the page scrolls under it", isProbe, at => {
    const row = screen().height / rows().length;
    const lift = centre(health()!).y - (shell.querySelector(":scope > .grid-links")!.getBoundingClientRect().top - row / 2);
    const before = scrollY;
    scrollBy({ top: -lift, behavior: "instant" });
    if (Math.abs(before - scrollY - lift) > 1) throw fail(`The page could not scroll ${Math.round(lift)} px under the press`);
    return click(at);
  });
  if (!moved) throw fail("A scroll under the press left /health ↻ on its aim");
  const stoplight = (colour: string) => lab.querySelector<HTMLButtonElement>(".stoplight." + colour)!;

  // The tutorial's three cards, the second with its map over the workspace.
  const next = () => lab.querySelector<HTMLButtonElement>('.tour-next:not([aria-disabled="true"])');
  const advance = async () => {
    await until("the tutorial's next button", () => !!next());
    await press(next()!);
  };
  await press(stoplight("yellow"));
  await operable("on the tutorial's first card");
  await advance();
  await until("the tutorial's map", () => lab.hasAttribute("data-map"));
  await operable("on the tutorial's map");
  await advance();
  await until("the tutorial's last card", () => !lab.hasAttribute("data-map"));
  await operable("on the tutorial's last card");
  await advance();
  await until("the tutorial's end", () => !lab.querySelector(".tour"));
  await operable("after the tutorial");

  // Inspect picks /health. A pick selects the segment and runs none of its
  // actions: when the pick ends, the inspector opens and the page has told
  // no activation beyond the presses', and a late one fails a later count.
  await press(lab.querySelector("[data-inspect]")!);
  await pickOnBar(lab, "/health");
  await until("the pick to end", () => !document.querySelector<HTMLElement>("#inspect")!.inert);
  accounted("After an Inspect pick");
  await operable("after an Inspect pick");

  // Change the font while xterm is paused. It can defer drawing until
  // operable() scrolls back and checks the fit and the bar together.
  let screenInView = true;
  new IntersectionObserver(entries => (screenInView = entries.at(-1)!.isIntersecting))
    .observe(shell.querySelector(".xterm-screen")!);
  const size =() => document.querySelector<HTMLSelectElement>("#inspect .tools select");
  await until("the font size", () => !!size());
  for (const [value, what] of [["20", "a 20 px font"], ["", "the automatic font"]] as const) {
    size()!.scrollIntoView({ block: "nearest" });
    await until(`the terminal out of view before ${what}`, () => !screenInView);
    const before = getComputedStyle(host).fontSize;
    choose(size()!, value);
    await until(what, () => getComputedStyle(host).fontSize !== before);
    await operable("at " + what);
  }
  await press(document.querySelector("#inspect .close-inspect")!);

  // The project floats over the workspace beside the terminal.
  await minimized(lab.querySelector(".project-window.floating")!, "Minimizing the project",
    () => operable("while the project is minimized"));
  await operable("after the project is restored");

  // Maximizing floats the same terminal over the site, and the green light
  // or Escape returns to the workspace.
  const ways = [["the green light", () => press(stoplight("green"))], ["Escape", () => key("Escape")]] as const;
  for (const [way, leave] of ways) {
    await press(stoplight("green"));
    await until("the floating terminal", () => lab.matches(":modal") && !!lab.querySelector(".session-window.floating"));
    const floating = lab.querySelector<HTMLElement>(".session-window.floating")!;
    await operable("over the maximized site");
    // The grip carries the window to each corner of the free space and back.
    for (const [corner, across, down] of [["top left", 0, 0], ["bottom right", 1, 1], ["middle", 0.5, 0.4]] as const) {
      const area = floating.parentElement!.getBoundingClientRect();
      const from = floating.getBoundingClientRect();
      const to = { x: area.left + (area.width - from.width) * across, y: area.top + (area.height - from.height) * down };
      const grip = centre(floating.querySelector(".window-grip")!);
      await drag(grip, { x: grip.x + to.x - from.left, y: grip.y + to.y - from.top });
      await until(`the floating terminal dragged to the ${corner}`, () => {
        const box = floating.getBoundingClientRect();
        return Math.abs(box.left - to.x) < 2 && Math.abs(box.top - to.y) < 2;
      });
      await operable(`with the floating terminal dragged to the ${corner}`);
    }
    // Folded, the terminal shows no bar, so only its title strip remains.
    await minimized(floating, "Minimizing the floating terminal", async () => {});
    await operable("after the floating terminal is restored");
    const canvas = surfaceOf(shell);
    const before = pageBounds(canvas);
    const backingWidth = canvas.width;
    const probe = controls().find(isProbe)!;
    const point = centre(probe);
    const label = probe.getAttribute("aria-label")!;
    const u = (point.x - before.left) / before.width;
    const v = (point.y - before.top) / before.height;
    await withPanelPaintHeld(async pending => {
      await leave();
      await until("the restored viewport with the old bar still painted", () => {
        const after = pageBounds(canvas);
        return !lab.matches(":modal") && pending() > 0 && !misplaced() &&
          Math.abs(after.width - before.width) > 1 && canvas.width === backingWidth;
      });
      // The browser scales the accepted raster into the restored canvas.
      // Aim at that picture before the replacement can change its hit map.
      const after = pageBounds(canvas);
      const at = { x: after.left + u * after.width, y: after.top + v * after.height };
      const arrived = await landed("a press on the retained /health ↻", () => click(at), undefined, label);
      if (!arrived || !near(arrived.at, at) || canvas.width !== backingWidth)
        throw fail("A press did not reach the retained raster at " + spot(at));
    });
    await until("the replacement bar to paint at the restored width", () => canvas.width !== backingWidth);
    await operable("after returning by " + way);
  }
  accounted("At the phase's end");
}
