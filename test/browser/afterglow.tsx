import type { Examples, Guide } from "../../site/guide-api";
import { mount } from "../../site/ui/index";
import { middle, nextFrame, type Point } from "./workspace";

// [LAW:no-ambient-temporal-coupling] Each wait names what it waits for and
// ends when the page shows it, so an overrun says which context stalled.
async function until<T>(what: string, find: () => T | null | undefined | false): Promise<T> {
  for (let frame = 0; frame < 300; frame++) {
    const found = find();
    if (found) return found;
    await nextFrame();
  }
  throw Error("Never saw " + what);
}

const centre = (element: Element) => middle(element.getBoundingClientRect());
const named = (element: Element | null) =>
  element ? `${element.tagName.toLowerCase()}.${element.className} "${element.textContent!.slice(0, 40)}"` : "nothing";

// A mouse click as Chrome delivers it to whatever is drawn at a point.
function click(at: Point) {
  const target = document.elementFromPoint(at.x, at.y);
  if (!target) throw Error(`Nothing is drawn at ${at.x}, ${at.y}`);
  const init = { bubbles: true, cancelable: true, composed: true, clientX: at.x, clientY: at.y, pointerId: 1, pointerType: "mouse", isPrimary: true, button: 0 };
  target.dispatchEvent(new PointerEvent("pointerdown", init));
  target.dispatchEvent(new PointerEvent("pointerup", init));
  target.dispatchEvent(new PointerEvent("click", { ...init, detail: 1 }));
}

// A choice in a select, as the browser reports it to the page.
function choose(select: HTMLSelectElement, value: string) {
  select.value = value;
  select.dispatchEvent(new Event("change", { bubbles: true }));
}

// [LAW:verifiable-goals] The Afterglow page, as a visitor opens it, keeps
// its bar an instrument through everything around it: the tutorial, Inspect
// and a font change, maximizing the site and returning by the green light
// or Escape, moving and minimizing the floating terminal, and minimizing
// the project. After each, every control the bar shows is visible and is
// what a press at its centre reaches, a pointer's click and the keyboard
// each run its action, and it is the same session with the draft the
// visitor typed. A minimized window leaves nothing to press.
export async function afterglow(guide: Guide, examples: Examples) {
  mount(guide, examples, false);
  const lab = await until("the workspace", () => document.querySelector<HTMLDialogElement>("dialog.lab"));
  const fail = (message: string) => Error(`${message} in a ${innerWidth}×${innerHeight} window`);
  const launch = await until("the launch button", () =>
    Array.from(lab.querySelectorAll<HTMLButtonElement>(".launch button")).find(button => !button.disabled));
  launch.click();
  const notice = document.getElementById("notice")!;
  const controls = () => Array.from(lab.querySelectorAll<HTMLButtonElement>(".grid-links button:enabled"));
  const health = (context: string) => until("the /health control " + context, () =>
    controls().find(button => button.textContent!.includes("/health")));
  await health("after launch");

  // The visitor's draft waits in the prompt through every context.
  const terminal = lab.querySelector(".xterm")!;
  const draft = "keep this draft";
  terminal.querySelector("textarea")!.dispatchEvent(new InputEvent("input", { data: draft, inputType: "insertText" }));
  await until("the draft in the prompt", () => terminal.querySelector(".xterm-rows")!.textContent!.includes(draft));

  async function activated(what: string, act: () => void) {
    notice.replaceChildren();
    act();
    await until(what + " to run its action", () => notice.textContent!.startsWith("Activated "))
      .catch(() => { throw fail(`${what} ran nothing; the notice says ${JSON.stringify(notice.textContent)}`); });
  }

  async function operable(context: string) {
    // The first frame after a change in layout can still show the bar
    // where it was; the next publication must put each control back.
    function misplaced() {
      for (const button of controls()) {
        button.scrollIntoView({ block: "nearest", inline: "nearest" });
        if (!button.checkVisibility({ opacityProperty: true, visibilityProperty: true }))
          return `${named(button)} is pressable but not visible`;
        const hit = document.elementFromPoint(centre(button).x, centre(button).y);
        if (hit?.closest("button") !== button) return `${named(button)} is under ${named(hit)}`;
      }
      return controls().some(button => button.textContent!.includes("/health")) ? "" : "The bar shows no /health control";
    }
    let miss = "";
    for (let frame = 0; frame < 30 && (miss = misplaced()); frame++) await nextFrame();
    if (miss) throw fail(miss + " " + context);
    const probe = await health(context);
    probe.scrollIntoView({ block: "nearest", inline: "nearest" });
    await activated(`A click on /health ${context}`, () => click(centre(probe)));
    (await health(context)).focus();
    await activated(`Enter on /health ${context}`, () => (document.activeElement as HTMLButtonElement).click());
    const terminals = lab.querySelectorAll(".xterm");
    if (terminals.length !== 1 || terminals[0] !== terminal || lab.querySelector(".launch"))
      throw fail("The session was replaced " + context);
    if (!terminal.querySelector(".xterm-rows")!.textContent!.includes(draft)) throw fail("The draft was lost " + context);
  }

  // A minimized window answers a press only on its title strip: where its
  // contents and its bar's controls were, a press reaches what lies beneath.
  async function minimized(frame: Element, context: string) {
    const contents = Array.from(frame.children).filter(child => !child.matches(".window-bar"));
    const left = [...controls().filter(button => frame.contains(button)), ...contents].map(centre);
    const fold = frame.querySelector<HTMLButtonElement>(".fold-window")!;
    fold.click();
    await until(context, () => fold.getAttribute("aria-expanded") === "false");
    for (const at of left) {
      const hit = document.elementFromPoint(at.x, at.y);
      if (hit && frame.contains(hit) && !hit.closest(".window-bar"))
        throw fail(`${context} left ${named(hit)} to press at ${Math.round(at.x)}, ${Math.round(at.y)}`);
    }
    fold.click();
    await until("the restored window", () => fold.getAttribute("aria-expanded") === "true");
  }

  await operable("after launch");
  const stoplight = (colour: string) => lab.querySelector<HTMLButtonElement>(".stoplight." + colour)!;

  // The tutorial's three cards, the second with its map over the workspace.
  stoplight("yellow").click();
  const next = () => until("the tutorial's next button", () =>
    lab.querySelector<HTMLButtonElement>('.tour-next:not([aria-disabled="true"])'));
  await operable("on the tutorial's first card");
  (await next()).click();
  await until("the tutorial's map", () => lab.hasAttribute("data-map"));
  await operable("on the tutorial's map");
  (await next()).click();
  await until("the tutorial's last card", () => !lab.hasAttribute("data-map"));
  await operable("on the tutorial's last card");
  (await next()).click();
  await until("the tutorial's end", () => !lab.querySelector(".tour"));
  await operable("after the tutorial");

  // Inspect picks a placement without running it, and its font size
  // redraws the terminal and the bar.
  lab.querySelector<HTMLButtonElement>("[data-inspect]")!.click();
  const pick = await until("a placement to pick", () => lab.querySelector<HTMLButtonElement>(".grid-links button[data-pick]:enabled"));
  notice.replaceChildren();
  click(centre(pick));
  const size = await until("the font size", () => document.querySelector<HTMLSelectElement>("#inspect .tools select"));
  if (notice.textContent) throw fail("Picking a placement ran " + JSON.stringify(notice.textContent));
  const host = lab.querySelector<HTMLElement>(".shell-host")!;
  for (const [value, what] of [["20", "a 20 px font"], ["", "the automatic font"]] as const) {
    const before = getComputedStyle(host).fontSize;
    choose(size, value);
    await until(what, () => getComputedStyle(host).fontSize !== before);
    await operable("at " + what);
  }
  document.querySelector<HTMLButtonElement>("#inspect .close-inspect")!.click();

  // The project floats over the workspace beside the terminal.
  await minimized(lab.querySelector(".project-window.floating")!, "Minimizing the project");
  await operable("after the project is restored");

  // Maximizing floats the same terminal over the site. The grip writes the
  // window's place as two fractions of the free space, and synthetic
  // pointers cannot take its capture, so the phase writes them as it does.
  for (const leave of [() => stoplight("green").click(), () => lab.dispatchEvent(new Event("cancel", { cancelable: true }))]) {
    stoplight("green").click();
    const floating = await until("the floating terminal", () =>
      lab.matches(":modal") && lab.querySelector<HTMLElement>(".session-window.floating"));
    await operable("over the maximized site");
    for (const [across, down] of [["0%", "0%"], ["100%", "100%"], ["50%", "40%"]]) {
      floating.style.setProperty("--across", across);
      floating.style.setProperty("--down", down);
      await operable(`with the floating terminal moved to ${across} across and ${down} down`);
    }
    await minimized(floating, "Minimizing the floating terminal");
    await operable("after the floating terminal is restored");
    leave();
    await until("the workspace again", () => !lab.matches(":modal"));
    await operable("after returning from the maximized site");
  }
}
