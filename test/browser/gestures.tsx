import type { Display, Guide } from "../../site/guide-api";
import { nextFrame, until, type Point } from "./runner";
import { middle, openWorkspace } from "./workspace";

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
// pointer lifts where it ends, by default where it went down. Its click or
// middle click follows the pointerup there; a right click's menu opens
// before it lifts on macOS and after it on Windows. Each carries the
// press's pointerId and button. The mouse is pointer 1; each touch is a new
// one, and a touch is one finger, because Chrome makes no click from a
// gesture with two fingers down. A click can take another engine's shape
// instead. The browser's own click targeting is not exercised; the bar's is.
const MOUSE = 1;
type Lift = { init?: PointerEventInit; click?: Click; to?: Point; menuFirst?: boolean };
function pointers() {
  let touches = 40;
  return (at: Point, pointerType: "mouse" | "touch", button = 0) => {
    const pointerId = pointerType === "mouse" ? MOUSE : ++touches;
    const base = { bubbles: true, cancelable: true, composed: true, clientX: at.x, clientY: at.y, pointerId, pointerType, isPrimary: true, button };
    under(at).dispatchEvent(new PointerEvent("pointerdown", base));
    return (type: "click" | "auxclick" | "contextmenu", lift: Lift = {}) => {
      const { init = {}, click = CHROME, to = at, menuFirst = type === "contextmenu" } = lift;
      const target = under(to);
      const ending = { ...base, clientX: to.x, clientY: to.y };
      const events = [
        new PointerEvent("pointerup", ending),
        new click.Event(type, { ...ending, detail: type === "contextmenu" ? 0 : 1, ...click.init, ...init }),
      ];
      for (const event of menuFirst ? events.reverse() : events) target.dispatchEvent(event);
      return target;
    };
  };
}

// How a click reaches the page. Chrome gives it the pointer's own id.
// WebKit gives it the mouse's (bug 282988): modelled from WebKit's source,
// not observed on a device. An engine whose clicks are not yet Pointer
// Events sends a plain MouseEvent with a click count.
type Click = { engine: string; init: PointerEventInit; Event: typeof MouseEvent };
const CHROME: Click = { engine: "Chrome", init: {}, Event: PointerEvent };
const CLICKS: readonly Click[] = [
  CHROME,
  { engine: "WebKit", init: { pointerId: MOUSE, pointerType: "mouse" }, Event: PointerEvent },
  { engine: "a MouseEvent engine", init: {}, Event: MouseEvent },
];

// ■ Stop's bound gestures, as the mouse makes them.
const GESTURES = [
  { what: "middle click", name: "middle", type: "auxclick", button: 1, lift: {} },
  { what: "right click whose menu opens first", name: "right", type: "contextmenu", button: 2, lift: { menuFirst: true } },
  { what: "right click whose menu follows the lift", name: "right", type: "contextmenu", button: 2, lift: { menuFirst: false } },
  { what: "ctrl-click", name: "ctrl+left", type: "click", button: 0, lift: { init: { ctrlKey: true } } },
] as const;

// [LAW:verifiable-goals] The moving bar stays an instrument on the surface
// Qwen uses, at a desktop width and at one narrow enough to wrap its action:
// motion never covers a control or takes the prompt's focus, each gesture
// reaches the segment drawn under it with that segment's own binding, a
// pointer's activation runs only on the control that pointer went down on,
// and Inspect picks the placement without shifting the bar or acting.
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
    await until(what + " to be confirmed", () => !!state.problem);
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
    shell.begin("");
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
    // The check samples painted frames until the wheel has moved, then ten
    // frames of it moving: the sample, not a budget.
    let moved = false;
    console.info(`checking painted frames until the wheel moves at ${width} columns`);
    for (let sampled = 0; sampled < 10; sampled += moved ? 1 : 0) {
      await nextFrame();
      moved ||= inked() !== first;
      for (const button of links.querySelectorAll<HTMLButtonElement>("button:enabled")) {
        if (under(middleOf(button)).closest("button") !== button)
          throw fail("Motion covered " + JSON.stringify(button.textContent));
      }
      if (document.activeElement !== prompt) throw fail("Motion took focus from the prompt");
    }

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
      press(at, "mouse")("click", { init: { ctrlKey: true } });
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

    // [LAW:no-ambient-temporal-coupling] A pointer's activation runs only on
    // the control that pointer went down on, whatever other pointers do and
    // whatever its click says. The slot shows ■ Stop or ↶ Undo; the session
    // moving on replaces the one shown with the other.
    function shown() {
      const [action, other] = ["stop", "undo"].filter(action => controls(action).length);
      if (!action || other) throw fail("The slot does not show exactly one of ■ Stop and ↶ Undo");
      return action;
    }
    async function change() {
      const refusal = await guide.activate(binding(display, shown()).url);
      if (refusal) throw fail(refusal);
      display = await show();
    }
    function refused(what: string) {
      if (state.activated.length || !state.problem.includes("bar changed"))
        throw fail(what + " ran " + JSON.stringify(state.activated));
      state.problem = "";
    }
    const plain = middleOf(rows);
    if (under(plain).closest("button")) throw fail("The terminal's middle is a control");
    const mark = binding(display, "mark").url;
    for (const click of CLICKS) {
      const as = ` with ${click.engine}'s click`;

      // A finger held on the action while it is replaced, lifted where it
      // went down, runs nothing. A fresh tap there runs the replacement.
      const at = middleOf(control(shown()));
      const held = touch(at);
      await change();
      const replacement = shown();
      if (held("click", { click }).closest("button")?.dataset.action !== replacement)
        throw fail("The replacement did not take the action's place");
      refused("A touch held through the change" + as);
      touch(at)("click", { click });
      await took(binding(display, replacement).url, "A fresh tap on the replacement" + as);
      display = await show();

      // The same, while the mouse goes down on the replacement: the
      // finger's lift runs nothing, and the mouse's own click runs it.
      const finger = touch(middleOf(control(shown())));
      await change();
      const pressed = shown();
      const mouse = press(middleOf(control(pressed)), "mouse");
      finger("click", { click });
      refused("A touch held through the change, after the mouse pressed the replacement," + as);
      mouse("click", { click });
      await took(binding(display, pressed).url, "The mouse's click on the replacement" + as);
      display = await show();

      // With the mouse held on ✎ Mark, a finger that went down on no
      // control, or on an action that was then replaced, runs nothing when
      // it lifts over ✎ Mark. The mouse's own click still runs ✎ Mark.
      const marker = control("mark");
      const onMark = press(middleOf(marker), "mouse");
      touch(plain)("click", { click, to: middleOf(marker) });
      refused("A touch begun on no control and lifted over ✎ Mark" + as);
      const replaced = touch(middleOf(control(shown())));
      await change();
      if (control("mark") !== marker) throw fail("✎ Mark became a new control when the action changed");
      replaced("click", { click, to: middleOf(marker) });
      refused("A touch begun on a replaced action and lifted over ✎ Mark" + as);
      onMark("click", { click });
      await took(mark, "The mouse's click on ✎ Mark" + as);
      display = await show();

      // With the mouse held on ✎ Mark, a finger's tap on the action runs
      // it, and the mouse's click then runs ✎ Mark.
      const holding = press(middleOf(control("mark")), "mouse");
      const tapped = shown();
      touch(middleOf(control(tapped)))("click", { click });
      await took(binding(display, tapped).url, "A tap while the mouse holds ✎ Mark" + as);
      display = await show();
      holding("click", { click });
      await took(mark, "The mouse's click on ✎ Mark after a tap" + as);
      display = await show();
    }

    // Each bound gesture begun on ↶ Undo while ■ Stop takes its place runs
    // nothing, and on ■ Stop itself runs ■ Stop's binding. The mouse makes
    // them, and its events have the same shape in Chrome and WebKit.
    for (const { what, name, type, button, lift } of GESTURES) {
      await change();
      const begun = press(middleOf(control("undo")), "mouse", button);
      await change();
      begun(type, lift);
      refused(`A ${what} begun on ↶ Undo and ended on ■ Stop`);
      press(middleOf(control("stop")), "mouse", button)(type, lift);
      const url = binding(display, "stop").gestures?.[name];
      if (!url) throw fail("■ Stop has no " + name + " gesture");
      await took(url, `A ${what} on ■ Stop`);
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
    await until("hovering in Inspect highlights the placement", () => pick.classList.contains("highlight"));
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
