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
import type { LiquidSample } from "./liquid.js";
import type { Picture, LayoutHost } from "./host.js";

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

function placeInk(button: HTMLButtonElement, slot: Slot) {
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

// [LAW:one-source-of-truth] Linear interpolation between column
// centers and constant half cells at the walls preserve the plotted area.
function surface({ depths, height }: LiquidSample) {
  const y = (i: number) => (1 - depths[i]! / height) * 100 + "%";
  const right = depths.length - 1;
  return (
    "polygon(0% 100%,0% " +
    y(0) +
    "," +
    depths
      .map((_, i) => ((i + 0.5) * 100) / depths.length + "% " + y(i))
      .join(",") +
    ",100% " +
    y(right) +
    ",100% 100%)"
  );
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
      root.append(stage);
      const observer = new win.ResizeObserver(() => input.invalidate());
      observer.observe(stage);
      const measure = layout(space, (node, active = true) =>
        active ? observer.observe(node) : observer.unobserve(node),
      );
      const scene = output?.connect(stage, input.invalidate);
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
            const draw = picture.drawings.get(control);
            if (!draw || draw.pose.presence === "hidden") {
              node.remove();
              buttons.delete(control);
            }
          }
          let previous: Element = space;
          for (const [control, draw] of picture.drawings) {
            if (draw.pose.presence === "hidden") continue;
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
            // Tab order follows layout even when a surface rises in front.
            if (previous.nextElementSibling !== node)
              stage.insertBefore(node, previous.nextElementSibling);
            previous = node;
            let ink = shown.get(node);
            if (ink?.slot !== draw.slot) {
              ink = placeInk(node, draw.slot);
              node.className = draw.content.className ?? "";
              node.setAttribute("aria-label", draw.content.label);
              shown.set(node, ink);
            }
            if (!scene) ink.paint(draw.pose.liquid);
            else node.style.color = "transparent";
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
          picture.layers.forEach(([c], i) => {
            buttons.get(c)!.style.zIndex = String(i + 1);
          });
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
