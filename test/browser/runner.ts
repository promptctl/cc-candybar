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
export type Box = { left: number; right: number; top: number; bottom: number };

// [LAW:one-source-of-truth] How the phases read the motion layer's light.
// A pixel stands at its centre and a box is half-open, as pixels tile: two
// readings on adjacent rows meet at a fractional edge, and a pixel there is
// the reading's that holds its centre.
export const within = (p: Point, box: Box) => p.x >= box.left && p.x < box.right && p.y >= box.top && p.y < box.bottom;

// The bar's motion layer: its one direct canvas besides the prism's wake.
export function motionLayerOf(bar: HTMLElement) {
  const layer = bar.querySelector<HTMLCanvasElement>(":scope > canvas:not(.prism-wake)");
  if (!layer) throw Error("The bar mounted no motion layer");
  return layer;
}

// The light layer's painted pixels where Chrome shows them: centres in CSS
// px from the layer's corner, and the size of one of its pixels there. Chrome
// fits the canvas's pixels to its CSS box, whatever scale the layer drew at.
export function litPixels(light: HTMLCanvasElement) {
  const { width, height } = light;
  const area = light.getBoundingClientRect();
  const pixel = { w: area.width / width, h: area.height / height };
  const pixels = light.getContext("2d")!.getImageData(0, 0, width, height).data;
  const points: Point[] = [];
  for (let i = 3; i < pixels.length; i += 4)
    if (pixels[i]! > 0) points.push({ x: (((i >> 2) % width) + 0.5) * pixel.w, y: (Math.floor((i >> 2) / width) + 0.5) * pixel.h });
  return { points, pixel };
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

export const centre = (element: Element): Point => {
  const { x, y, width, height } = element.getBoundingClientRect();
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
  if (!hit || !element.contains(hit)) throw fail(`A press on ${named(element)} would reach ${named(hit)}`);
  return at;
}
export const press = (element: Element) => click(aimAt(element));

// [LAW:single-enforcer] A visitor's Inspect pick of the Qwen bar's reading
// whose label holds `label`: the pick button over it, once it is drawn.
export async function pickOnBar(lab: Element, label: string) {
  const pick = () =>
    Array.from(lab.querySelectorAll(".agent-shell > .grid-links button[data-pick]:enabled")).find((button) => button.textContent!.includes(label));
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
  host.className = "grid-links web-bar";
  host.style.cssText = "position:absolute;left:0;top:0;width:1080px;white-space:pre;font:17px/24px Powerline,Menlo,Consolas,monospace;font-variant-ligatures:none";
  return document.body.appendChild(host);
}

// A wait on a promise the page settles, named as `until` names its wait.
export function awaited<T>(what: string, promise: Promise<T>): Promise<T> {
  announce(what);
  return promise;
}

const announce = (what: string) => console.info("waiting until " + what);
