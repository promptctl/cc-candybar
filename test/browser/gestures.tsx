import type { Guide } from "../../site/guide-api";
import { aimAt, key, mouse, nextFrame, panelDocument, panelOf, press, readPixels, send, surfaceOf, until } from "./runner";
import { openWorkspace } from "./workspace";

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
    mark: { template: '{{ action "mark" "✎ Mark" }} {{ .note }}' },
    docs: { template: '{{ link "https://example.org/a" "A" }}{{ link "https://example.org/b" "B" }}' },
  },
  root: { h: ["model", "work", "mark", "docs"] },
});

// [LAW:behavior-not-structure] Let Chrome deliver its own pointer capture,
// context menu, synthesized click, and keyboard events inside the panel.
export async function gestures(guide: Guide) {
  for (const width of [66, 22]) await operate(guide, width);
}

async function operate(guide: Guide, width: number) {
  const notices = guide.apply(CONFIG, "qwen");
  if (notices.length) throw Error(notices.join("\n"));
  const { state, player, links, rows, shell, render, ...workspace } = await openWorkspace(guide, width);
  player.resize(width);
  const fail = (message: string) => Error(`${message} at ${width} columns`);
  const controls = (action: string) => Array.from(panelOf(links).querySelectorAll<HTMLButtonElement>(
    `button[data-action="${action}"]:enabled`,
  ));
  async function show(action: string, note?: string) {
    const display = await guide.render({ width, rows: 40 });
    await workspace.show(display);
    await until(`the live ${action} button at ${width} columns`, () => {
      if (state.problem) throw fail(state.problem);
      // A wrapped replacement can reserve more terminal rows after its
      // first paint. Aim when the terminal and panel show that same fit.
      const doc = panelDocument(links);
      const bar = doc?.querySelector<HTMLElement>('main[data-phase="live"] .controls');
      const frame = doc?.defaultView!.frameElement;
      return player.presented.get()?.display === display && !!bar && !!frame &&
        frame.checkVisibility({ visibilityProperty: true }) &&
        links.clientHeight === frame.clientHeight && frame.clientHeight === bar.clientHeight &&
        controls(action).length > 0 && (!note || bar.textContent!.includes(note));
    });
    return controls(action);
  }
  async function took(what: string) {
    await until(what + " to be confirmed", () => !!state.problem);
    if (!state.problem.startsWith("Activated ") || state.activated.length !== 1)
      throw fail(what + " reported " + state.problem + " and ran " + JSON.stringify(state.activated));
    state.activated.length = 0;
    state.problem = "";
  }

  try {
    shell.write("Qwen is editing index.html\n");
    shell.begin("");
    const stops = await show("stop");
    if (width < 30 && stops.length < 2) throw fail("Expected ■ Stop to wrap across lines");
    const prompt = rows.closest(".xterm")?.querySelector("textarea");
    if (!prompt) throw fail("The terminal has no prompt");
    prompt.focus();
    await nextFrame();
    if (document.activeElement !== prompt) throw fail("The moving bar took the prompt's focus");

    // Once the wheel has resampled the ink, adjacent links with the
    // same typography still need a separate keyboard stop for each URL.
    const pixels = () => readPixels(surfaceOf(links)).data;
    const initial = pixels();
    await until("motion on the live links", () => pixels().some((value, i) => value !== initial[i]));
    const panel = panelOf(links);
    const a = panel.querySelector<HTMLButtonElement>('button[aria-label="A"]:enabled');
    if (!a || a.textContent !== "A") throw fail("The first link lost its own label");
    a.focus();
    for (const name of ["A", "B"]) {
      if (name === "B") await key("Tab");
      if (panel.activeElement?.getAttribute("aria-label") !== name)
        throw fail("Keyboard focus skipped link " + name);
      await key("Enter");
      await until("the link labelled " + name + " to open", () => !!state.opened.length || !!state.problem);
      const opened = state.opened.splice(0);
      if (opened.length !== 1 || opened[0] !== "https://example.org/" + name.toLowerCase())
        throw fail("Pressing Enter on " + name + " opened " + JSON.stringify(opened));
    }

    // A wrapped control has one binding on every line it paints.
    for (let i = 0; i < stops.length; i++) {
      for (const [button, buttons, modifiers, result] of [
        ["middle", 4, 0, "middle"],
        ["right", 2, 0, "right"],
        ["left", 1, 2, "ctrl"],
      ] as const) {
        const at = aimAt(controls("stop")[i]!);
        await mouse({ type: "mouseMoved", ...at });
        await mouse({ type: "mousePressed", ...at, button, buttons, modifiers, clickCount: 1 });
        await mouse({ type: "mouseReleased", ...at, button, buttons: 0, modifiers, clickCount: 1 });
        await took(`${result} on fragment ${i}`);
        await show("stop", result);
      }
    }

    const keyed = controls("stop").at(-1)!;
    keyed.focus();
    if (panelOf(links).activeElement !== keyed) throw fail("■ Stop could not take keyboard focus");
    await key("Enter");
    await took("Enter on ■ Stop");
    const [undo] = await show("undo");

    // WebKit acts at pointer-down. Replace the button while a finger is
    // still touching it and let Chrome synthesize the release over Stop.
    const at = aimAt(undo!);
    await send("Input.dispatchTouchEvent", { type: "touchStart", touchPoints: [at] });
    await took("Touch on ↶ Undo");
    await show("stop");
    // A different pointer can use an unrelated action while the finger
    // stays down. Neither release can run Stop or run Mark a second time.
    const mark = aimAt(controls("mark")[0]!);
    await mouse({ type: "mousePressed", ...mark, button: "left", buttons: 1, clickCount: 1 });
    await took("Mouse press on ✎ Mark while touching the replaced action");
    const [stop] = await show("stop", "mark");
    await send("Input.dispatchTouchEvent", { type: "touchEnd", touchPoints: [] });
    await mouse({ type: "mouseReleased", ...mark, button: "left", buttons: 0, clickCount: 1 });
    await nextFrame();
    if (state.activated.length || state.problem) throw fail("A release activated a replacement or repeated an action");
    await press(stop!);
    await took("Fresh click on ■ Stop");
    await show("undo");

    // The same point asks for an explanation while Inspect is active.
    const layout = () => JSON.stringify(Array.from(panelOf(links).querySelectorAll(".row button"), element => {
      const { x, y, width, height } = element.getBoundingClientRect();
      return [x, y, width, height];
    }));
    const before = layout();
    state.picking = true;
    render();
    const inspect = () => panelOf(links).querySelector<HTMLButtonElement>('button[data-pick="work"]:enabled');
    await until("Inspect to offer the work placement", () => !!inspect());
    const pick = aimAt(inspect()!);
    await mouse({ type: "mouseMoved", ...pick });
    const doc = panelOf(links);
    const feedback = doc.querySelector<HTMLElement>("[data-pointer-feedback]");
    if (!feedback || doc.defaultView!.getComputedStyle(feedback).outlineStyle === "none")
      throw fail("The Inspect pick had no visible outline");
    if (layout() !== before) throw fail("Hovering in Inspect moved the bar");
    await press(inspect()!);
    await until("the picked placement", () => !!state.picks.length || !!state.activated.length);
    if (state.picks.at(-1)?.name !== "work" || state.activated.length)
      throw fail("Inspect picked " + state.picks.at(-1)?.name + " and ran " + JSON.stringify(state.activated));
    if (layout() !== before) throw fail("Inspect moved the bar");
    if (state.problem) throw fail(state.problem);
  } finally {
    workspace.close();
  }
}
