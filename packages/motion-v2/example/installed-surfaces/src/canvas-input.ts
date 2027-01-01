import type { DesktopMapping, DesktopPoint } from "@promptctl/candymotion";

// [LAW:one-source-of-truth] The canvas can move or stretch after its last paint.
// Convert the current client point into the displayed picture's mapping.
export function displayedPoint(
  canvas: Pick<HTMLCanvasElement, "width" | "height" | "getBoundingClientRect">,
  mapping: DesktopMapping,
  client: DesktopPoint,
): DesktopPoint | undefined {
  const rect = canvas.getBoundingClientRect();
  if (!rect.width || !rect.height) return undefined;
  return {
    x: mapping.x + (client.x - rect.left) * canvas.width / rect.width / mapping.scale,
    y: mapping.y + (client.y - rect.top) * canvas.height / rect.height / mapping.scale,
  };
}

// [LAW:no-ambient-temporal-coupling] Capture loss ends the same gesture as cancellation.
export function bindCanvasPointers(
  canvas: HTMLCanvasElement,
  handlers: {
    down(event: PointerEvent): boolean;
    up(event: PointerEvent): void;
    cancel(event: PointerEvent): void;
  },
) {
  canvas.addEventListener("pointerdown", (event) => {
    if (handlers.down(event)) canvas.setPointerCapture?.(event.pointerId);
  });
  canvas.addEventListener("pointerup", handlers.up);
  canvas.addEventListener("pointercancel", handlers.cancel);
  canvas.addEventListener("lostpointercapture", handlers.cancel);
}

// [LAW:no-ambient-temporal-coupling] Each pointer remembers whether its own
// target was already selected at press time, independently of other pointers.
export function pointerChoices() {
  const held = new Map<number, boolean>();
  return {
    begin(pointer: number, route: string, selected: string | undefined) {
      held.set(pointer, route === selected);
    },
    end(pointer: number) {
      const choice = held.get(pointer);
      held.delete(pointer);
      return choice;
    },
    cancel(pointer: number) {
      return held.delete(pointer);
    },
  };
}
