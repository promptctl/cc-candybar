import { pixelsPerMetre, type Point } from "./geometry.js";
import type { AirSample } from "./air-grid.js";

// [LAW:effects-at-boundaries] One batched vector plot for an accepted
// field. No drawing code advances the air or schedules another frame.
export function windPlot(stage: HTMLElement) {
  let pen: CanvasRenderingContext2D | undefined;
  return (samples: Iterable<AirSample>, extent: Point) => {
    let first = true;
    for (const field of samples) {
      if (!pen) {
        const canvas = stage.ownerDocument.createElement("canvas");
        canvas.setAttribute("aria-hidden", "true");
        canvas.dataset.motionAir = "";
        canvas.style.cssText =
          "position:absolute;pointer-events:none;inset:0;z-index:-3;width:100%;height:100%";
        const ctx = canvas.getContext("2d");
        if (!ctx) throw Error("Air plot needs a 2D canvas");
        pen = ctx;
        stage.append(canvas);
      }
      const ctx = pen;
      if (first) {
        const { canvas } = ctx;
        const ratio = stage.ownerDocument.defaultView!.devicePixelRatio;
        const width = extent.x * pixelsPerMetre,
          height = extent.y * pixelsPerMetre;
        if (
          canvas.width !== Math.round(width * ratio) ||
          canvas.height !== Math.round(height * ratio)
        ) {
          canvas.width = Math.round(width * ratio);
          canvas.height = Math.round(height * ratio);
        }
        if (!canvas.width || !canvas.height) return;
        ctx.setTransform(
          canvas.width / width,
          0,
          0,
          canvas.height / height,
          0,
          0,
        );
        ctx.clearRect(0, 0, width, height);
        first = false;
      }
      ctx.lineWidth = 1.35;
      ctx.lineCap = "round";
      ctx.strokeStyle = "oklch(83% 0.119 179 / 0.82)";
      ctx.beginPath();
      field.visit((x, y, u, v) => {
        const speed = Math.hypot(u, v);
        if (speed < 0.012) return;
        const length =
          (field.spacing * pixelsPerMetre * 0.83 * speed) / (0.24 + speed);
        const dx = (u * length) / speed,
          dy = (v * length) / speed;
        const tipX = x * pixelsPerMetre + dx / 2,
          tipY = y * pixelsPerMetre + dy / 2;
        ctx.moveTo(tipX - dx, tipY - dy);
        ctx.lineTo(tipX, tipY);
        if (length > 4) {
          ctx.lineTo(tipX - 0.28 * dx - 0.2 * dy, tipY - 0.28 * dy + 0.2 * dx);
          ctx.moveTo(tipX, tipY);
          ctx.lineTo(tipX - 0.28 * dx + 0.2 * dy, tipY - 0.28 * dy - 0.2 * dx);
        }
      });
      ctx.stroke();
    }
    if (first && pen) {
      pen.canvas.remove();
      pen = undefined;
    }
  };
}
