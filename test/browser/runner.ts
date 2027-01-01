import type { Display } from "../../site/guide-api";
import type { DisplayClock } from "../../src/render/animation-scheduler";
import { ANSWER, BINDING, LANDING, type Answer, type Command } from "./runner-wire";

// The page's side of the Chrome tier's runner (test/helpers/chrome-replay.ts):
// how a page reports its run, asks for the browser's own input, and waits.

const page = window as unknown as Record<string, unknown>;

// The page's run, set as the page's script runs: the runner reads it once the
// page has loaded, reports the text it settles to, and fails with the error
// it rejects with.
export function land(run: Promise<string>) {
  page[LANDING] = run;
}

// [LAW:no-shared-mutable-globals] This module owns the page's commands:
// only send() adds a pending answer, and only the runner's call to ANSWER
// settles one.
const answers = new Map<number, PromiseWithResolvers<unknown>>();
let ids = 0;
page[ANSWER] = (...[id, error, result]: Answer) => {
  const answer = answers.get(id)!;
  answers.delete(id);
  if (error === null) answer.resolve(result);
  else answer.reject(Error(error));
};

// A DevTools command the runner sends on the page's behalf, answered with
// its result or failing with Chrome's error.
export function send(method: string, params: object): Promise<unknown> {
  const command: Command = { id: ++ids, method, params };
  const answer = Promise.withResolvers<unknown>();
  answers.set(command.id, answer);
  (page[BINDING] as (payload: string) => void)(JSON.stringify(command));
  return answer.promise;
}

export type Point = { x: number; y: number };

// [LAW:one-source-of-truth] Motion and Shatter draw in the same child
// document. The terminal can keep its host between panel attachments.
export const panelDocument = (host: Element) =>
  host.querySelector<HTMLIFrameElement>("iframe.candybar")?.contentDocument;

export function panelOf(host: Element) {
  const panel = panelDocument(host);
  if (!panel) throw Error("The WebKit bar has no panel");
  return panel;
}

export const shatterOf = (host: Element) =>
  panelDocument(host)?.querySelector<HTMLCanvasElement>("canvas[data-shatter]") ?? null;

export function surfaceOf(host: Element) {
  const canvas = panelOf(host).querySelector<HTMLCanvasElement>("canvas[data-motion-view]");
  if (!canvas) throw Error("The WebKit panel has no Motion surface");
  return canvas;
}

// [LAW:effects-at-boundaries] Preserve Shatter frames for readback after
// Chrome has composited them, only in the test host's panel documents.
export function preserveFrames(host: HTMLElement) {
  let previous: Document | undefined;
  const observer = new MutationObserver(() => {
    const doc = panelDocument(host);
    if (!doc || doc === previous) return;
    previous = doc;
    const proto = doc.defaultView!.HTMLCanvasElement.prototype;
    const get = proto.getContext;
    proto.getContext = function (this: HTMLCanvasElement, type: string, options?: object) {
      return get.bind(this)(type, type === "webgl2" ? { ...options, preserveDrawingBuffer: true } : options);
    } as typeof get;
  });
  observer.observe(host, { childList: true, subtree: true });
  return () => observer.disconnect();
}

// The same readback works for the interactive canvas and its WebGL overlay.
export function readPixels(canvas: HTMLCanvasElement) {
  const copy = document.createElement("canvas");
  copy.width = canvas.width;
  copy.height = canvas.height;
  const ctx = copy.getContext("2d")!;
  ctx.drawImage(canvas, 0, 0);
  return ctx.getImageData(0, 0, copy.width, copy.height);
}

// The text a guide's display shows, its cells' runs joined.
export const shownOf = (display: Display) => display.lines.flat().flatMap((cell) => cell.runs.map((run) => run.text)).join("");

// Trusted mouse input, as the browser makes it for a real pointer: hit
// testing, pointer capture and the click that follows a press all happen
// in the browser. Its fields are Input.dispatchMouseEvent's.
export const mouse = (event: {
  type: "mousePressed" | "mouseReleased" | "mouseMoved";
  x: number;
  y: number;
  button?: "none" | "left" | "middle" | "right";
  buttons?: number;
  clickCount?: number;
  modifiers?: number;
}) => send("Input.dispatchMouseEvent", event);

// A left-button drag from one point to another, as a person makes it.
export async function drag(from: Point, to: Point) {
  await mouse({ type: "mouseMoved", ...from });
  await mouse({ type: "mousePressed", ...from, button: "left", buttons: 1, clickCount: 1 });
  await mouse({ type: "mouseMoved", ...to, button: "left", buttons: 1 });
  await mouse({ type: "mouseReleased", ...to, button: "left", buttons: 0, clickCount: 1 });
}

// A wheel turned over a point, scrolling down by `deltaY` CSS pixels.
// Chrome refuses a wheel event that lacks either delta.
export const wheel = (at: Point, deltaY: number) =>
  send("Input.dispatchMouseEvent", { type: "mouseWheel", ...at, deltaX: 0, deltaY });

// A left click: the same press and release, with no travel between them.
export const click = (at: Point) => drag(at, at);

// [LAW:single-enforcer] DevTools takes main viewport coordinates even
// for an input delivered to the document inside the panel.
export function pageBounds(element: Element) {
  const box = element.getBoundingClientRect();
  const frame = element.ownerDocument.defaultView!.frameElement;
  if (!frame) return box;
  const outer = frame.getBoundingClientRect();
  return new DOMRect(outer.x + frame.clientLeft + box.x, outer.y + frame.clientTop + box.y, box.width, box.height);
}

export const centre = (element: Element): Point => {
  const { x, y, width, height } = pageBounds(element);
  return { x: x + width / 2, y: y + height / 2 };
};
export const named = (element: Element | null) =>
  element ? `${element.tagName.toLowerCase()}.${element.className} "${element.textContent!.trim().slice(0, 40)}"` : "nothing";

// A failure on the page, with the window it happened in.
export const fail = (message: string) => Error(`${message} in a ${innerWidth}×${innerHeight} window`);

// [LAW:single-enforcer] A visitor's click on a control: they scroll it into
// view and press its centre. A press that would reach something else fails
// here, by name, rather than acting on whatever is drawn there.
export function aimAt(element: Element) {
  element.scrollIntoView({ block: "nearest", inline: "nearest" });
  const at = centre(element);
  const hit = document.elementFromPoint(at.x, at.y);
  // The panel hit-tests its own painted canvas. Its buttons provide
  // keyboard input and the coordinates of each drawn label.
  const target = element.ownerDocument.defaultView!.frameElement ?? element;
  if (!hit || !target.contains(hit)) throw fail(`A press on ${named(element)} would reach ${named(hit)}`);
  return at;
}
export const press = (element: Element) => click(aimAt(element));

// [LAW:single-enforcer] A visitor's Inspect pick of the Qwen bar's reading
// whose label holds `label`: the pick button over it, once it is drawn.
export async function pickOnBar(lab: Element, label: string) {
  const shell = lab.querySelector(".agent-shell")!;
  const pick = () => {
    const panel = panelDocument(shell);
    if (!panel || shatterOf(shell)) return;
    return Array.from(panel.querySelectorAll("button[data-pick]:enabled")).find((button) => button.textContent!.includes(label));
  };
  await until(`${label} to be pickable`, () => !!pick());
  await press(pick()!);
}

// [LAW:single-enforcer] A page's boundary the test stands in for has one
// owner: a second taker would leave the first waiting on what it no longer
// receives.
const owners = new Set<string>();
function owned(boundary: string) {
  if (owners.has(boundary)) throw Error(`The test already owns this page's ${boundary}`);
  owners.add(boundary);
}

// [LAW:no-shared-mutable-globals] exception: headless Chrome grants no
// clipboard, so the test stands in for the page's: this is its one owner,
// for the life of the page, and it keeps every text written, in order.
export function takeClipboard() {
  owned("clipboard");
  const written: string[] = [];
  Object.defineProperty(navigator, "clipboard", {
    configurable: true,
    value: { writeText: async (text: string) => void written.push(text) },
  });
  return written;
}

// [LAW:no-shared-mutable-globals] exception: a download leaves the page, so
// the test keeps each one the page starts, by the link it clicks, for the
// life of the page. The link is still clicked. Its bytes are read at once,
// before the page revokes its URL.
export function takeDownloads() {
  owned("downloads");
  const taken: Promise<{ filename: string; bytes: Uint8Array }>[] = [];
  const click = HTMLAnchorElement.prototype.click;
  HTMLAnchorElement.prototype.click = function (this: HTMLAnchorElement) {
    if (this.download) {
      const { download: filename, href } = this;
      taken.push(fetch(href).then(async (response) => ({ filename, bytes: new Uint8Array(await response.arrayBuffer()) })));
    }
    click.call(this);
  };
  return taken;
}

// The keys a phase presses, with the fields Input.dispatchKeyEvent needs to
// make the browser's own key events: Enter's text is what activates a
// focused button, and Escape is what cancels a modal dialog.
const KEYS = {
  Tab: { code: "Tab", windowsVirtualKeyCode: 9 },
  Enter: { code: "Enter", windowsVirtualKeyCode: 13, text: "\r" },
  Escape: { code: "Escape", windowsVirtualKeyCode: 27 },
} as const;

// A trusted press and release of one key, delivered to the focused element.
export async function key(name: keyof typeof KEYS) {
  await send("Input.dispatchKeyEvent", { type: "keyDown", key: name, ...KEYS[name] });
  const { code, windowsVirtualKeyCode } = KEYS[name];
  await send("Input.dispatchKeyEvent", { type: "keyUp", key: name, code, windowsVirtualKeyCode });
}

// Text typed into the focused element, as a keyboard's input method commits it.
export const typed = (text: string) => send("Input.insertText", { text });

// The page's next rendering update.
export const nextFrame = () => new Promise<number>(requestAnimationFrame);

// [LAW:no-ambient-temporal-coupling] A wait on what the page produces ends
// when its condition holds, checked at each rendering update, or when its
// test ends and the runner closes the page: never at a budget of its own.
// Every wait says what it waits for, so the page's log shows every wait it
// reached and a run its test's end cut off names the one it stood in.
export async function until(what: string, ok: () => boolean | Promise<boolean>) {
  announce(what);
  while (!(await ok())) await nextFrame();
}

// [LAW:no-ambient-temporal-coupling] A display clock a phase turns by hand.
// Its time moves only when the phase turns it, and each turn runs every
// timer and frame asked for before it, whatever the timer's delay: product
// durations are read at the instant the phase chose, on any machine.
export function handClock(time = performance.now()) {
  const scheduled = new Map<number, () => void>();
  let ids = 0;
  const later = (tick: () => void) => (scheduled.set(++ids, tick), ids);
  const forget = (id: number) => void scheduled.delete(id);
  const clock: DisplayClock = {
    document,
    performance: { now: () => time },
    requestAnimationFrame: later,
    setTimeout: later,
    cancelAnimationFrame: forget,
    clearTimeout: forget,
  };
  return {
    clock,
    now: () => time,
    // Date an input between presentation turns, including a delayed frame.
    elapse(ms: number) {
      time += ms;
    },
    // How many timers and frames wait for the next turn.
    pending: () => scheduled.size,
    turn(ms: number) {
      time += ms;
      const due = [...scheduled.values()];
      scheduled.clear();
      for (const tick of due) tick();
    },
  };
}

// [LAW:one-source-of-truth] A host for the guide's bar, at the page's width,
// font and line height.
export function barHost() {
  const host = document.createElement("div");
  host.className = "bounds";
  host.style.cssText = "position:absolute;left:0;top:0;width:1080px;white-space:pre;font:17px/24px Powerline,Menlo,Consolas,monospace;font-variant-ligatures:none";
  return document.body.appendChild(host);
}

// A wait on a promise the page settles, named as `until` names its wait.
export function awaited<T>(what: string, promise: Promise<T>): Promise<T> {
  announce(what);
  return promise;
}

const announce = (what: string) => console.info("waiting until " + what);
