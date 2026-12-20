import type { Display, Guide } from "../../site/guide-api";
import { nextFrame, openWorkspace } from "./workspace";

// Qwen's activity slot draws ■ Stop while it generates and ↶ Undo once it
// has edited, in the same place. Here a session value picks which.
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
  },
  segments: {
    work: {
      template: '{{ if eq .verb "undo" }}{{ action "undo" "↶ Undo the index.html edit" }}{{ else }}{{ action "stop" "■ Stop Qwen while it generates" }}{{ end }}',
    },
  },
  root: { h: ["model", "work"] },
});

type Point = { x: number; y: number };
const middleOf = (element: Element): Point => {
  const { x, y, width, height } = element.getBoundingClientRect();
  return { x: x + width / 2, y: y + height / 2 };
};

// [LAW:behavior-not-structure] Headless Chrome takes no trusted input, so
// each gesture is modelled as a touch: the press goes to whatever is drawn
// at a point, and the release to whatever is drawn there when it ends. The
// browser's own click targeting is not exercised; the bar's is.
let pointer = 40;
function touch(at: Point) {
  const pointerId = ++pointer;
  const base = { bubbles: true, cancelable: true, composed: true, clientX: at.x, clientY: at.y, pointerId, pointerType: "touch", isPrimary: true };
  document.elementFromPoint(at.x, at.y)!.dispatchEvent(new PointerEvent("pointerdown", base));
  return (type: "click" | "auxclick" | "contextmenu", init: PointerEventInit = {}) => {
    const target = document.elementFromPoint(at.x, at.y)!;
    target.dispatchEvent(new PointerEvent(type, { ...base, detail: type === "contextmenu" ? 0 : 1, ...init }));
    return target;
  };
}

// [LAW:verifiable-goals] The moving bar stays an instrument on the surface
// Qwen uses, at a desktop width and at one narrow enough to wrap its action:
// motion never covers a control or takes the prompt's focus, each gesture
// reaches the segment drawn under it with that segment's own binding, a
// touch begun on Stop and lifted after Undo took its place runs nothing,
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
  const unlisten = player.listen();
  const fail = (message: string) => Error(`${message} at ${width} columns`);
  const draw = () => guide.render({ width, rows: 40 });
  const binding = (display: Display, action: string) => {
    const link = display.lines.flat().find(cell => cell.runs[0]?.action === action)?.link;
    if (!link) throw fail("No " + action + " control drawn");
    return link;
  };
  const controls = (action: string) => Array.from(links.querySelectorAll<HTMLButtonElement>(`button[data-action="${action}"]:enabled`));
  // The player confirms an activation once the guide has run it.
  async function took(url: string, what: string) {
    const urls = state.activated.splice(0);
    if (urls.length !== 1 || urls[0] !== url) throw fail(what + " ran " + JSON.stringify(urls));
    while (!state.problem) await nextFrame();
    if (!state.problem.startsWith("Activated ")) throw fail(what + ": " + state.problem);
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
    const prompt = rows.closest(".xterm")!.querySelector<HTMLTextAreaElement>("textarea")!;
    prompt.focus();
    const inked = () => Array.from(links.querySelectorAll<HTMLElement>("[data-ink]"), span => getComputedStyle(span).color).join();
    const first = inked();
    let moved = false;
    for (let frame = 0; frame < 90 && !(moved && frame > 10); frame++) {
      await nextFrame();
      moved ||= inked() !== first;
      for (const button of links.querySelectorAll<HTMLButtonElement>("button:enabled")) {
        const { x, y } = middleOf(button);
        if (document.elementFromPoint(x, y)?.closest("button") !== button)
          throw fail("Motion covered " + JSON.stringify(button.textContent));
      }
      if (document.activeElement !== prompt) throw fail("Motion took focus from the prompt");
    }
    if (!moved) throw fail("The wheel did not move");

    // Every fragment of a wrapped segment is the same control.
    const link = binding(display, "stop");
    for (const [i, button] of stops.entries()) {
      const at = middleOf(button);
      touch(at)("auxclick", { button: 1 });
      await took(link.gestures!.middle!, `Middle click on fragment ${i}`);
      touch(at)("contextmenu", { button: 2 });
      await took(link.gestures!.right!, `Long press on fragment ${i}`);
      touch(at)("click", { ctrlKey: true });
      await took(link.gestures!["ctrl+left"]!, `Ctrl-click on fragment ${i}`);
    }

    // Keyboard focus is hover for the focused action, and Enter (a click
    // no pointer made) runs it.
    const keyed = stops.at(-1)!;
    keyed.focus();
    if (state.hover !== "stop") throw fail("Focus reported hover " + state.hover);
    keyed.click();
    await took(link.url, "Enter on ■ Stop");
    prompt.focus();
    display = await show();
    const undo = binding(display, "undo");
    const pressed = middleOf(controls("undo")[0]!);
    touch(pressed)("click");
    await took(undo.url, "A tap on ↶ Undo");
    display = await show();

    // [LAW:no-ambient-temporal-coupling] Hold a touch on ■ Stop while the
    // session moves on to ↶ Undo, then lift it where it went down.
    const stop = binding(display, "stop");
    const at = middleOf(controls("stop")[0]!);
    const lift = touch(at);
    const refusal = await guide.activate(stop.url);
    if (refusal) throw fail(refusal);
    display = await show();
    const under = lift("click");
    if (under.closest("button")?.dataset.action !== "undo") throw fail("↶ Undo did not take ■ Stop's place");
    if (state.activated.length || !state.problem.includes("bar changed"))
      throw fail("A touch held through the change ran " + JSON.stringify(state.activated));
    state.problem = "";
    touch(at)("click");
    await took(binding(display, "undo").url, "A fresh tap on ↶ Undo");
    display = await show();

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
    unlisten();
    workspace.close();
  }
}
