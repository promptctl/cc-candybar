import { localSpace } from "./coordinates.js";
import type { Control, Action } from "./inputs.js";
import type { Drawing, Hand, Interaction, Picture } from "./host.js";
import {
  difference,
  rotate,
  scale,
  pixelsPerMetre,
  type Point,
} from "./geometry.js";

interface Gesture {
  control: Control;
  action: Action;
}
interface Hit extends Gesture {
  local: Point;
}
interface Press extends Hit {
  id: number;
  start: Point;
  cancelled: boolean;
  hand?: Hand;
}

function active(d: Drawing | undefined): d is Drawing {
  return d?.pose.presence === "visible";
}

// [LAW:one-source-of-truth] A pointer is resolved in the last displayed
// geometry. The solver may subsequently have advanced past that pose.
export function hit(picture: Picture, at: Point): Hit | undefined {
  let result: Hit | undefined;
  for (const [control, draw] of picture.drawings) {
    if (!active(draw)) continue;
    const offset = rotate(
      difference(at, scale(draw.pose.center, pixelsPerMetre)),
      -draw.pose.angle,
    );
    const fitted = {
      x: offset.x + draw.slot.center.x,
      y: offset.y + draw.slot.center.y,
    };
    if (picture.fit.owns(control, fitted))
      result = {
        control,
        action: draw.content.action,
        local: scale(offset, 1 / pixelsPerMetre),
      };
  }
  return result;
}

export function gestures(
  stage: HTMLElement,
  buttons: ReadonlyMap<Control, HTMLButtonElement>,
  input: Interaction,
) {
  let accepted: Picture | undefined;
  let pointer: Press | undefined;
  let keyboard: Gesture | undefined;
  let cursor: Point | undefined;

  function live(target: Gesture) {
    const drawing = accepted?.drawings.get(target.control);
    return active(drawing) && drawing.content.action === target.action;
  }
  function choose(element: EventTarget | null) {
    if (!accepted) return;
    for (const [control, button] of buttons) {
      const drawing = accepted.drawings.get(control);
      if (button === element && active(drawing))
        return { control, action: drawing.content.action };
    }
    return undefined;
  }
  function target(point: Point) {
    if (!accepted) return;
    const at = localSpace(stage).point(point);
    const bounds = accepted.fit.extent;
    if (
      at.x < 0 ||
      at.y < 0 ||
      at.x >= bounds.x * pixelsPerMetre ||
      at.y >= bounds.y * pixelsPerMetre
    )
      return;
    return hit(accepted, at);
  }
  function hover() {
    const over = cursor && target(cursor);
    for (const [key, node] of buttons)
      node.toggleAttribute("data-hover", key === over?.control);
  }
  function cancelPointer() {
    const held = pointer;
    if (!held) return;
    pointer = undefined;
    held.hand?.release();
    if (stage.hasPointerCapture(held.id)) stage.releasePointerCapture(held.id);
  }
  function blur() {
    keyboard = undefined;
    cancelPointer();
  }

  const events = new AbortController();
  const options = { signal: events.signal };
  const position = (event: PointerEvent) => ({
    x: event.clientX,
    y: event.clientY,
  });

  stage.addEventListener(
    "pointerdown",
    (event) => {
      if (event.button !== 0 || pointer) return;
      const start = position(event);
      const found = target(start);
      if (!found) return;
      pointer = {
        ...found,
        start,
        id: event.pointerId,
        cancelled: false,
      };
      stage.setPointerCapture(event.pointerId);
    },
    options,
  );
  stage.addEventListener(
    "pointermove",
    (event) => {
      const point = position(event);
      cursor = point;
      hover();
      const held = pointer;
      if (!held || held.id !== event.pointerId) return;
      // Both ends in today's local space. A parent moving underneath
      // a stationary press cannot turn that press into a drag.
      const space = localSpace(stage);
      const end = space.point(point);
      const start = space.point(held.start);
      const at = scale(end, 1 / pixelsPerMetre);
      if (!held.hand && Math.hypot(end.x - start.x, end.y - start.y) > 3) {
        held.hand = input.grab(held.control, held.local, at);
      } else held.hand?.move(at);
    },
    options,
  );
  stage.addEventListener(
    "pointerup",
    (event) => {
      const held = pointer;
      if (!held || held.id !== event.pointerId) return;
      const end = target(position(event));
      cancelPointer();
      if (
        !held.hand &&
        !held.cancelled &&
        held.control === end?.control &&
        live(held)
      )
        held.action.run();
    },
    options,
  );
  for (const type of ["pointercancel", "lostpointercapture"] as const)
    stage.addEventListener(
      type,
      (e) => {
        if (pointer?.id === e.pointerId) cancelPointer();
      },
      options,
    );
  stage.addEventListener(
    "pointerleave",
    () => {
      cursor = undefined;
      hover();
    },
    options,
  );
  stage.ownerDocument.defaultView!.addEventListener("blur", blur, options);
  stage.addEventListener(
    "focusout",
    () => {
      keyboard = undefined;
    },
    options,
  );

  // [LAW:single-enforcer] Consume pointer and key gestures once. A native
  // click with no physical gesture still serves assistive technology.
  for (const type of ["keydown", "keyup"] as const)
    stage.addEventListener(
      type,
      (event) => {
        if (event.key !== "Enter" && event.key !== " ") return;
        event.preventDefault();
        if (event.repeat) return;
        const selected = choose(event.target);
        if (event.type === "keydown") {
          keyboard = selected;
          return;
        }
        const pressed = keyboard;
        keyboard = undefined;
        if (pressed && pressed.control === selected?.control && live(pressed))
          pressed.action.run();
      },
      options,
    );
  stage.addEventListener(
    "click",
    (event) => {
      if (event.detail !== 0) return;
      const selected = choose(event.target);
      if (selected && live(selected)) selected.action.run();
    },
    options,
  );
  return {
    accept(picture: Picture) {
      accepted = picture;
      if (keyboard && !live(keyboard)) keyboard = undefined;
      if (pointer) {
        if (!active(picture.drawings.get(pointer.control))) cancelPointer();
        else if (!live(pointer)) pointer.cancelled = true;
      }
      hover();
    },
    cancel() {
      accepted = undefined;
      blur();
      hover();
    },
    dispose() {
      events.abort();
      blur();
      accepted = undefined;
    },
  };
}
