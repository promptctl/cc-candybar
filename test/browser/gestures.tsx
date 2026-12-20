import type { Display, Guide } from "../../site/guide-api";
import { middle, nextFrame, openWorkspace, type Point } from "./workspace";

// Qwen's activity slot draws ■ Stop while it generates and ↶ Undo once it
// has edited, in the same place. Here a session value picks which, and
// ✎ Mark stays the same control while they change.
const CONFIG = JSON.stringify({
  globals: { renderer: "web", effect: "wheel", webTransitions: false, endcaps: "powerline", palette: "tokyo-night" },
  variables: {
    verb: { kind: "state", key: "verb", default: "stop" },
    note: { kind: "state", key: "note", default: "a" },
  },
  actions: {
    stop: { set: "verb", to: "undo", on: { middle: "middle", right: "right", "ctrl+left": "ctrl" } },
    undo: { set: "verb", to: "stop" },
    middle: { set: "note", to: "middle" },
    right: { set: "note", to: "right" },
    ctrl: { set: "note", to: "ctrl" },
    mark: { set: "note", to: "mark" },
  },
  segments: {
    work: {
      template: '{{ if eq .verb "undo" }}{{ action "undo" "↶ Undo the index.html edit" }}{{ else }}{{ action "stop" "■ Stop Qwen while it generates" }}{{ end }}',
    },
    mark: { template: '{{ action "mark" "✎ Mark" }}' },
  },
  root: { h: ["model", "work", "mark"] },
});

const middleOf = (element: Element) => middle(element.getBoundingClientRect());
function under({ x, y }: Point) {
  const element = document.elementFromPoint(x, y);
  if (!element) throw Error(`Nothing is drawn at ${x}, ${y}`);
  return element;
}

// [LAW:behavior-not-structure] The page's harness takes no trusted input,
// so each gesture is modelled as Chrome 159 delivers it (probed through
// DevTools Input): the press goes to whatever is drawn at a point, and the
// click, middle click or right click to whatever is drawn where it ends,
// by default where it went down, carrying the press's pointerId and
// button. The mouse is pointer 1; each touch is a new one, and a touch is
// one finger, because Chrome makes no click from a gesture with two fingers
// down. A click can take another engine's shape instead. The browser's own
// click targeting is not exercised; the bar's is.
const MOUSE = 1;
function pointers() {
  let touches = 40;
  return (at: Point, pointerType: "mouse" | "touch", button = 0) => {
    const pointerId = pointerType === "mouse" ? MOUSE : ++touches;
    const base = { bubbles: true, cancelable: true, composed: true, clientX: at.x, clientY: at.y, pointerId, pointerType, isPrimary: true, button };
    under(at).dispatchEvent(new PointerEvent("pointerdown", base));
    return (type: "click" | "auxclick" | "contextmenu", init: PointerEventInit = {}, click = CHROME, to = at) => {
      const target = under(to);
      target.dispatchEvent(new click.Event(type, { ...base, detail: type === "contextmenu" ? 0 : 1, ...click.init, ...init }));
      return target;
    };
  };
}

// How a touch's click reaches the page. Chrome gives it the touch's own
// pointer. WebKit labels it the mouse, the pointer its clicks default to
// (bug 282988, reopened): modelled from WebKit's source, not observed on a
// device. An engine whose clicks are not yet Pointer Events sends a plain
// MouseEvent with a click count.
type Click = { engine: string; init: PointerEventInit; Event: typeof MouseEvent };
const CHROME: Click = { engine: "Chrome", init: {}, Event: PointerEvent };
const CLICKS: readonly Click[] = [
  CHROME,
  { engine: "Safari", init: { pointerId: MOUSE, pointerType: "mouse" }, Event: PointerEvent },
  { engine: "a MouseEvent engine", init: {}, Event: MouseEvent },
];

// [LAW:verifiable-goals] The moving bar stays an instrument on the surface
// Qwen uses, at a desktop width and at one narrow enough to wrap its action:
// motion never covers a control or takes the prompt's focus, each gesture
// reaches the segment drawn under it with that segment's own binding, a
// touch begun on Stop and lifted after Undo took its place runs nothing,
// whichever control it lifts over, and Inspect picks the placement without shifting the bar or acting.
export async function gestures(guide: Guide) {
  for (const width of [66, 22]) await operate(guide, width);
}

async function operate(guide: Guide, width: number) {
  const notices = guide.apply(CONFIG, "qwen");
  if (notices.length) throw Error(notices.join("\n"));
  const { state, player, links, rows, shell, render, ...workspace } = await openWorkspace(guide, width);
  // The player redraws the session at its own width after every activation.
  player.resize(width);
  const press = pointers();
  const touch = (at: Point) => press(at, "touch");
  const fail = (message: string) => Error(`${message} at ${width} columns`);
  const draw = () => guide.render({ width, rows: 40 });
  const binding = (display: Display, action: string) => {
    const link = display.lines.flat().find(cell => cell.runs[0]?.action === action)?.link;
    if (!link) throw fail("No " + action + " control drawn");
    return link;
  };
  const controls = (action: string) => Array.from(links.querySelectorAll<HTMLButtonElement>(`button[data-action="${action}"]:enabled`));
  function control(action: string) {
    const [first] = controls(action);
    if (!first) throw fail("No enabled " + action + " button");
    return first;
  }
  // The player confirms an activation once the guide has run it.
  async function took(url: string, what: string) {
    const urls = state.activated.splice(0);
    if (urls.length !== 1 || urls[0] !== url) throw fail(what + " ran " + JSON.stringify(urls));
    for (let frame = 0; frame < 120 && !state.problem; frame++) await nextFrame();
    if (!state.problem.startsWith("Activated ")) throw fail(what + " was not confirmed: " + JSON.stringify(state.problem));
    state.problem = "";
  }
  async function show() {
    const display = await draw();
    await workspace.show(display);
    return display;
  }

  try {
    shell.write("Qwen is editing index.html\n");
    shell.begin();
    let display = await show();
    const stops = controls("stop");
    if (!display.window || !stops.length) throw fail("Expected the moving WebKit bar with ■ Stop");
    if (width < 30 && stops.length < 2)
      throw fail("Expected ■ Stop to wrap across lines, not " + JSON.stringify(display.lines.map(line =>
        line.map(cell => cell.runs.map(run => run.text).join("")))) + " (pending " + JSON.stringify(display.pending) + ")");

    // Motion paints between commits. On each painted frame every control
    // is still the element at its own centre, and the prompt keeps focus.
    const prompt = rows.closest(".xterm")?.querySelector("textarea");
    if (!prompt) throw fail("The terminal has no prompt");
    prompt.focus();
    const inked = () => Array.from(links.querySelectorAll<HTMLElement>("[data-ink]"), span => getComputedStyle(span).color).join();
    const first = inked();
    let moved = false;
    for (let frame = 0; frame < 90 && !(moved && frame > 10); frame++) {
      await nextFrame();
      moved ||= inked() !== first;
      for (const button of links.querySelectorAll<HTMLButtonElement>("button:enabled")) {
        if (under(middleOf(button)).closest("button") !== button)
          throw fail("Motion covered " + JSON.stringify(button.textContent));
      }
      if (document.activeElement !== prompt) throw fail("Motion took focus from the prompt");
    }
    if (!moved) throw fail("The wheel did not move");

    // Every fragment of a wrapped segment is the same control.
    const link = binding(display, "stop");
    const gesture = (name: string) => {
      const url = link.gestures?.[name];
      if (!url) throw fail("■ Stop has no " + name + " gesture");
      return url;
    };
    for (const [i, button] of stops.entries()) {
      const at = middleOf(button);
      press(at, "mouse", 1)("auxclick");
      await took(gesture("middle"), `Middle click on fragment ${i}`);
      press(at, "mouse", 2)("contextmenu");
      await took(gesture("right"), `Right click on fragment ${i}`);
      press(at, "mouse")("click", { ctrlKey: true });
      await took(gesture("ctrl+left"), `Ctrl-click on fragment ${i}`);
    }

    // Keyboard focus is hover for the focused action, and a click no
    // pointer made, as Enter or assistive technology makes, runs it.
    const keyed = stops.at(-1)!;
    keyed.focus();
    if (state.hover !== "stop") throw fail("Focus reported hover " + state.hover);
    keyed.click();
    await took(link.url, "A click with no pointer on ■ Stop");
    prompt.focus();
    display = await show();
    touch(middleOf(control("undo")))("click");
    await took(binding(display, "undo").url, "A tap on ↶ Undo");
    display = await show();

    // [LAW:no-ambient-temporal-coupling] Hold a touch on ■ Stop while the
    // session moves on to ↶ Undo, then lift it where it went down: nothing
    // runs. A fresh tap on ↶ Undo runs it. Each engine's click does both.
    for (const click of CLICKS) {
      const stop = binding(display, "stop");
      const at = middleOf(control("stop"));
      const held = touch(at);
      const refusal = await guide.activate(stop.url);
      if (refusal) throw fail(refusal);
      display = await show();
      if (held("click", {}, click).closest("button")?.dataset.action !== "undo")
        throw fail("↶ Undo did not take ■ Stop's place");
      if (state.activated.length || !state.problem.includes("bar changed"))
        throw fail(`A touch held through the change ran ${JSON.stringify(state.activated)} with ${click.engine}'s click`);
      state.problem = "";
      touch(at)("click", {}, click);
      await took(binding(display, "undo").url, `A fresh tap on ↶ Undo with ${click.engine}'s click`);
      display = await show();
    }

    // A press retires every press before it. The mouse goes down on ✎ Mark
    // and slides off; a finger then holds ■ Stop through the change and,
    // the bar having moved under it, lifts over ✎ Mark: nothing runs.
    for (const click of CLICKS) {
      const mark = control("mark");
      press(middleOf(mark), "mouse");
      const held = touch(middleOf(control("stop")));
      const refusal = await guide.activate(binding(display, "stop").url);
      if (refusal) throw fail(refusal);
      display = await show();
      if (control("mark") !== mark) throw fail("✎ Mark became a new control when ■ Stop changed");
      held("click", {}, click, middleOf(mark));
      if (state.activated.length || !state.problem.includes("bar changed"))
        throw fail(`A touch on ■ Stop lifted over ✎ Mark ran ${JSON.stringify(state.activated)} with ${click.engine}'s click`);
      state.problem = "";
      touch(middleOf(control("undo")))("click", {}, click);
      await took(binding(display, "undo").url, `A tap on ↶ Undo with ${click.engine}'s click`);
      display = await show();
    }

    // Inspect: hovering highlights the placement and picking names it, with
    // no span moving and no action run.
    state.picking = true;
    render();
    const boxes = () => JSON.stringify(Array.from(links.querySelectorAll("button, [data-ink]"), element => {
      const { x, y, width, height } = element.getBoundingClientRect();
      return [x, y, width, height];
    }));
    const before = boxes();
    const pick = links.querySelector<HTMLButtonElement>('button[data-pick="work"]:enabled');
    if (!pick) throw fail("Inspect has no work placement");
    // A pointer entering from outside the page. React commits hover at
    // continuous priority, after the event returns.
    pick.dispatchEvent(new MouseEvent("mouseover", { bubbles: true, relatedTarget: null }));
    for (let frame = 0; frame < 5 && !pick.classList.contains("highlight"); frame++) await nextFrame();
    if (!pick.classList.contains("highlight")) throw fail("Hovering in Inspect did not highlight the placement");
    if (boxes() !== before) throw fail("Hovering in Inspect moved the bar");
    touch(middleOf(pick))("click");
    if (state.picks.at(-1)?.name !== "work" || state.activated.length)
      throw fail("Inspect picked " + state.picks.at(-1)?.name + " and ran " + JSON.stringify(state.activated));
    if (boxes() !== before) throw fail("Inspecting moved the bar");
    state.picking = false;
    render();
    if (state.problem) throw fail(state.problem);
  } finally {
    workspace.close();
  }
}
