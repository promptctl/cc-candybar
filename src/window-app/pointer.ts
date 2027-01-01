import { sameHover, type Hover } from "../click/gesture.js";
import { pointerFeedback } from "../render/pointer-facts.js";
import type { Control } from "./controls.js";

// A menu can replace a control in place while keeping its action name.
function sameControl(a: Control, b: Control) {
  return (
    a.action === b.action &&
    a.binding === b.binding &&
    a.at.row === b.at.row &&
    a.occurrence === b.occurrence
  );
}

// [LAW:one-source-of-truth] The viewport supplies a position. Its current
// hit owns the press, the cursor, the paint and the renderer's hover facts.
// The action name alone cannot distinguish two instances or unnamed links.
export function panelPointer(
  bar: HTMLElement,
  hitAt: (x: number, y: number) => Control | undefined,
  changed: (over: Hover, at: Control["at"] | null) => void,
  options?: AddEventListenerOptions,
) {
  const doc = bar.ownerDocument;
  const win = doc.defaultView!;
  const mark = doc.createElement("span");
  mark.setAttribute("aria-hidden", "true");
  mark.hidden = true;
  bar.append(mark);

  let position: { x: number; y: number } | undefined;
  let current: { hit: Control; pressedBy?: number } | undefined;
  const read = (): Hover => ({
    hover: current?.hit.action ?? null,
    mouseDown: current?.pressedBy !== undefined,
  });

  function update(hit: Control | undefined, pressedBy?: number) {
    const wasOverControl = !!current;
    if (!wasOverControl && !hit?.clickable) return;
    const before = read();
    current = hit?.clickable ? { hit, pressedBy } : undefined;
    if (current?.hit.inspect)
      mark.dataset.inspectTitle = current.hit.inspect.name;
    else if (mark.dataset.inspectTitle) delete mark.dataset.inspectTitle;
    const over = read();
    if (wasOverControl !== !!current) {
      mark.hidden = !current;
    }
    bar.style.cursor = current?.hit.inspect
      ? "crosshair"
      : current
        ? "pointer"
        : "";
    if (current) {
      const { box, color } = current.hit;
      const surface = bar.getBoundingClientRect();
      Object.assign(mark.style, {
        left: box.left - surface.left + "px",
        top: box.top - surface.top + "px",
        width: box.width + "px",
        height: box.height + "px",
        color,
      });
      const feedback = pointerFeedback(over);
      if (mark.dataset.pointerFeedback !== feedback)
        mark.dataset.pointerFeedback = feedback;
    } else delete mark.dataset.pointerFeedback;
    if (!sameHover(before, over)) changed(over, current?.hit.at ?? null);
  }

  // A menu can move under a stationary pointer. Recheck its position on
  // presentation, scroll and resize, without carrying a press to a new hit.
  function recheck() {
    const button = !position && doc.activeElement;
    const focus =
      button &&
      button.matches(".row button:focus-visible") &&
      button.getBoundingClientRect();
    const hit = position
      ? hitAt(position.x, position.y)
      : focus
        ? hitAt(focus.left + focus.width / 2, focus.top + focus.height / 2)
        : undefined;
    mark.toggleAttribute("data-focus", !!focus);
    update(
      hit,
      hit && current && sameControl(hit, current.hit)
        ? current.pressedBy
        : undefined,
    );
  }
  function leave() {
    position = undefined;
    update(undefined);
  }
  function release(event: PointerEvent) {
    if (current?.pressedBy !== event.pointerId) return;
    if (event.type === "pointercancel" || event.pointerType === "touch")
      return leave();
    position = { x: event.clientX, y: event.clientY };
    update(hitAt(position.x, position.y));
  }
  win.addEventListener("resize", recheck, options);
  doc.body.addEventListener("scroll", recheck, options);
  bar.addEventListener(
    "focusin",
    () => {
      position = undefined;
      recheck();
    },
    options,
  );
  bar.addEventListener("focusout", recheck, options);
  doc.addEventListener(
    "pointermove",
    (event) => {
      position = { x: event.clientX, y: event.clientY };
      recheck();
    },
    options,
  );
  doc.documentElement.addEventListener("pointerleave", leave, options);
  win.addEventListener("blur", leave, options);
  const capture = { ...options, capture: true };
  doc.addEventListener("pointerup", release, capture);
  doc.addEventListener("pointercancel", release, capture);
  return {
    read,
    recheck,
    press(event: PointerEvent, hit: Control) {
      position = { x: event.clientX, y: event.clientY };
      update(hit, event.pointerId);
    },
  };
}
