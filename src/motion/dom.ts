import type { Control } from "./inputs.js";
import {
  bounds,
  metres,
  pixelsPerMetre,
  type Entry,
  type SlotFit,
  type Slot,
} from "./geometry.js";
import { localSpace } from "./coordinates.js";
import { windPlot } from "./air-ink.js";
import { drawGuides } from "./guides.js";
import { gestures } from "./gestures.js";
import { waterline, type LiquidSample } from "./liquid.js";
import type { Picture, LayoutHost } from "./host.js";

/** Present synchronously before the host accepts input. Invalidate to
 * request a refit (e.g. after context restoration). Dispose on disconnect. */
export interface Output {
  connect(
    stage: HTMLElement,
    invalidate: () => void,
  ): {
    present(picture: Picture): void;
    dispose(): void;
  };
}

type Measure = (entries: readonly Entry[], seconds: number) => SlotFit;
type Layout = (
  space: HTMLElement,
  observe: (node: Element, active?: boolean) => void,
) => Measure;

function placeInk(
  button: HTMLButtonElement,
  slot: Slot,
  scene?: ReturnType<Output["connect"]>,
) {
  const { x, y, width, height } = bounds(slot.spans);
  const ox = slot.center.x - x,
    oy = slot.center.y - y;
  Object.assign(button.style, {
    width: width + "px",
    height: height + "px",
    left: -ox + "px",
    top: -oy + "px",
    transformOrigin: ox + "px " + oy + "px",
  });
  const panes = slot.spans.map((b) => {
    const run = button.ownerDocument.createElement("span");
    run.dataset.motionRun = "";
    run.textContent = b.text;
    run.style.cssText =
      "position:absolute;box-sizing:border-box;display:grid;place-content:center;white-space:pre;overflow:hidden;pointer-events:auto;isolation:isolate";
    Object.assign(run.style, {
      left: b.x - x + "px",
      top: b.y - y + "px",
      width: b.width + "px",
      height: b.height + "px",
    });
    return { run, span: b };
  });
  button.replaceChildren(...panes.map((p) => p.run));
  // A custom output owns all visible ink. Keep the native spans as
  // focus and pointer targets, with no DOM gauge behind them.
  if (scene) {
    button.style.color = "transparent";
    return { slot };
  }
  let previous: LiquidSample | undefined;
  const gauges: HTMLElement[] = [];
  // [LAW:one-source-of-truth] The spans are windows into one tank.
  // The gauge sits inside the existing clip, underneath live text.
  return {
    slot,
    paint(water?: LiquidSample) {
      if (previous === water) return;
      previous = water;
      if (!water) {
        while (gauges.length) gauges.pop()!.remove();
        return;
      }
      if (!gauges.length)
        panes.forEach(({ span, run }) => {
          const ink = button.ownerDocument.createElement("i");
          ink.dataset.motionLiquid = "";
          ink.setAttribute("aria-hidden", "true");
          ink.style.cssText =
            "position:absolute;z-index:-1;pointer-events:none;background:var(--motion-liquid,oklch(80% 0.12 205))";
          Object.assign(ink.style, {
            left: x - span.x + "px",
            top: y - span.y + "px",
            width: width + "px",
            height: height + "px",
          });
          run.append(ink);
          gauges.push(ink);
        });
      const shape = surface(water);
      for (const ink of gauges) {
        ink.style.clipPath = shape;
        ink.style.transform = water.floor === "top" ? "scaleY(-1)" : "";
      }
    },
  };
}

function surface(water: LiquidSample) {
  const edge = waterline(water).map(
    ({ x, depth }) => x * 100 + "% " + (1 - depth / water.height) * 100 + "%",
  );
  return "polygon(0% 100%," + edge.join(",") + ",100% 100%)";
}

// [LAW:effects-at-boundaries] Both layouts have one DOM presenter. The
// measurement layer never sees the moving buttons or their exit clips.
export function layoutHost(
  root: HTMLElement,
  layout: Layout,
  output?: Output,
): LayoutHost {
  const doc = root.ownerDocument;
  const win = doc.defaultView;
  if (!win) throw Error("A layout needs a display window");
  return {
    clock: win,
    connect(input) {
      const stage = doc.createElement("div");
      stage.dataset.motionStage = "";
      stage.style.cssText =
        "position:relative;overflow:hidden;width:100%;height:100%;min-height:inherit;touch-action:none;isolation:isolate";
      const space = doc.createElement("div");
      space.setAttribute("aria-hidden", "true");
      space.style.cssText =
        "position:relative;visibility:hidden;width:100%;min-width:0";
      stage.append(space);
      const scene = output?.connect(stage, input.invalidate);
      root.append(stage);
      const observer = new win.ResizeObserver(() => input.invalidate());
      observer.observe(stage);
      const measure = layout(space, (node, active = true) =>
        active ? observer.observe(node) : observer.unobserve(node),
      );
      const buttons = new Map<Control, HTMLButtonElement>();
      const shown = new WeakMap<
        HTMLButtonElement,
        ReturnType<typeof placeInk>
      >();
      const guides = drawGuides(stage);
      const plot = windPlot(stage);
      const handler = gestures(stage, buttons, input);

      return {
        fit(entries, seconds) {
          // [LAW:parse-dont-validate] A collapsed ancestor removes the
          // stage's box. A real zero-width box still has a valid fit.
          if (!stage.getClientRects().length) return;
          const fit = measure(entries, seconds);
          const { width, height } = localSpace(stage);
          return {
            ...fit,
            extent: metres({ x: width, y: height }),
          };
        },
        present(picture) {
          scene?.present(picture);
          for (const [control, node] of buttons) {
            if (!picture.drawings.has(control)) {
              node.remove();
              buttons.delete(control);
            }
          }
          let depth = 0;
          for (const [control, draw] of picture.drawings) {
            let node = buttons.get(control);
            if (!node) {
              node = doc.createElement("button");
              node.type = "button";
              node.dataset.motionControl = "";
              node.style.cssText =
                "position:absolute;display:block;padding:0;margin:0;border:0;background:transparent;color:inherit;font:inherit;pointer-events:none;overflow:visible";
              stage.append(node);
              buttons.set(control, node);
            }
            node.style.zIndex = String(++depth);
            let ink = shown.get(node);
            if (ink?.slot !== draw.slot) {
              ink = placeInk(node, draw.slot, scene);
              node.className = draw.content.className ?? "";
              node.setAttribute("aria-label", draw.content.label);
              shown.set(node, ink);
            }
            ink.paint?.(draw.pose.liquid);
            const exiting = draw.pose.presence === "exiting";
            node.disabled = exiting;
            node.inert = exiting;
            node.style.clipPath = exiting
              ? "inset(0 " + (100 - 100 * draw.aperture) + "% 0 0)"
              : "";
            const { center, angle } = draw.pose;
            node.style.transform =
              "translate3d(" +
              center.x * pixelsPerMetre +
              "px," +
              center.y * pixelsPerMetre +
              "px,0) rotate(" +
              angle +
              "rad)";
          }
          // Native tab order follows the host's slots, independently of
          // which surface covers a neighbor. Exits are inert.
          let previous: Element = space;
          for (const control of picture.fit.slots.keys()) {
            const node = buttons.get(control);
            if (!node) continue;
            if (previous.nextElementSibling !== node)
              stage.insertBefore(node, previous.nextElementSibling);
            previous = node;
          }
          plot(picture.fields.values(), picture.fit.extent);
          guides(picture);
          handler.accept(picture);
        },
        cancel() {
          handler.cancel();
          for (const button of buttons.values()) button.disabled = true;
        },
        dispose() {
          observer.disconnect();
          handler.dispose();
          scene?.dispose();
          buttons.clear();
          stage.remove();
        },
      };
    },
  };
}
