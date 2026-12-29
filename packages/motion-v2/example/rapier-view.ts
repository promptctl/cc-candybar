import type { Subscription } from "@promptctl/candymotion";

interface Transform {
  readonly x: number;
  readonly y: number;
  readonly angle: number;
}
interface Rectangle {
  readonly halfWidth: number;
  readonly halfHeight: number;
}
interface Vertex {
  readonly x: number;
  readonly y: number;
}
interface Outline {
  readonly contours: ReadonlyArray<readonly Vertex[]>;
  readonly mark: Vertex;
  readonly ink: string;
  readonly span: { width: number; height: number };
}
interface Drawing {
  readonly box: Transform | undefined;
  readonly support: Transform | undefined;
  readonly revision: number;
  readonly tick: number;
}
export function presenter(
  container: globalThis.HTMLElement,
  [shape, base]: readonly [Rectangle | Outline, Rectangle],
) {
  const canvas = container.ownerDocument.createElement("canvas");
  canvas.style.cssText = "width:100%;height:100%;display:block";
  canvas.setAttribute("aria-label", "Marked amber part above a fixed platform");
  container.replaceChildren(canvas);
  const context = canvas.getContext("2d")!;
  function draw({ box, support, revision, tick }: Drawing, light = 0) {
    const w = container.clientWidth,
      h = container.clientHeight;
    if (!w || !h) return;
    const span = "span" in shape ? shape.span : { width: 4.7, height: 4 };
    const scale = Math.min(w / span.width, h / span.height),
      ratio = container.ownerDocument.defaultView?.devicePixelRatio ?? 1;
    if (
      canvas.width !== Math.round(w * ratio) ||
      canvas.height !== Math.round(h * ratio)
    ) {
      canvas.width = Math.round(w * ratio);
      canvas.height = Math.round(h * ratio);
    }
    canvas.dataset.tick = String(tick);
    canvas.dataset.revision = String(revision);
    const c = context;
    c.setTransform(ratio, 0, 0, ratio, 0, 0);
    c.clearRect(0, 0, w, h);
    c.translate(w / 2, h * 0.81);
    const grid = scale / 4;
    c.fillStyle = "#354148";
    for (let i = -Math.ceil(w / 2 / grid); i <= w / 2 / grid; i++) {
      for (let j = -Math.ceil(h / grid); j < 0; j++)
        c.fillRect(i * grid, j * grid, 1.6, 1.6);
    }
    function place(p: Transform, paint: () => void) {
      c.save();
      c.translate(p.x * scale, -p.y * scale);
      c.rotate(-p.angle);
      paint();
      c.restore();
    }
    if (support)
      place(support, () => {
        const a = base.halfWidth * scale,
          b = base.halfHeight * scale;
        c.fillStyle = "#334147";
        c.fillRect(-a, -b, 2 * a, 2 * b);
        c.save();
        c.beginPath();
        c.rect(-a, -b, 2 * a, 2 * b);
        c.clip();
        c.strokeStyle = "#46565c";
        c.lineWidth = 1.5;
        c.beginPath();
        for (let x = -a - 2 * b; x < a; x += 14) {
          c.moveTo(x, b);
          c.lineTo(x + 2 * b, -b);
        }
        c.stroke();
        c.restore();
        c.fillStyle = "#aec2c9";
        c.fillRect(-a, -b, 2 * a, 2);
      });
    c.fillStyle = "#879aa1";
    c.font = "12px ui-monospace, monospace";
    c.fillText("1 m", -w * 0.5 + 25, -18);
    c.fillRect(-w * 0.5 + 24, -scale, 13, 1.5);
    c.fillRect(-w * 0.5 + 24, -scale, 1.5, scale - 40);
    if (!box) return;
    place(box, () => {
      if ("contours" in shape) {
        c.beginPath();
        for (const contour of shape.contours) {
          contour.forEach(({ x, y }, i) =>
            i === 0
              ? c.moveTo(x * scale, -y * scale)
              : c.lineTo(x * scale, -y * scale),
          );
          c.closePath();
        }
        const metal = c.createLinearGradient(
          -scale,
          -2 * scale,
          scale,
          2 * scale,
        );
        metal.addColorStop(0, "#ffda93");
        metal.addColorStop(1, "#ee8341");
        c.fillStyle = metal;
        c.fill("evenodd");
        c.strokeStyle = "#ffe1ad";
        c.lineWidth = 1.5;
        c.stroke();
        if (light) {
          c.save();
          c.globalAlpha = light;
          c.shadowBlur = 18;
          c.shadowColor = "#fff1c2";
          c.fillStyle = "#fff3bd";
          c.fill("evenodd");
          c.restore();
        }
        c.beginPath();
        c.moveTo(-6, 0);
        c.lineTo(6, 0);
        c.moveTo(0, -6);
        c.lineTo(0, 6);
        c.strokeStyle = "#603814";
        c.stroke();
        c.translate(shape.mark.x * scale, -shape.mark.y * scale);
        c.beginPath();
        c.arc(0, 0, scale * 0.155, 0, Math.PI * 2);
        c.fillStyle = shape.ink;
        c.fill();
        c.strokeStyle = "#fff7cd";
        c.stroke();
        return;
      }
      const a = shape.halfWidth * scale,
        b = shape.halfHeight * scale;
      const gradient = c.createLinearGradient(-a, -b, a, b);
      gradient.addColorStop(0, "#ffce7e");
      gradient.addColorStop(1, "#f89146");
      c.beginPath();
      c.roundRect(-a, -b, 2 * a, 2 * b, 5);
      c.fillStyle = gradient;
      c.fill();
      c.strokeStyle = "#ffda9b";
      c.lineWidth = 1.5;
      c.stroke();
      c.strokeStyle = "#87451d";
      c.lineWidth = 1;
      c.beginPath();
      c.roundRect(-a + 6, -b + 6, 2 * a - 12, 2 * b - 12, 3);
      c.stroke();
      c.fillStyle = "#37271b";
      c.beginPath();
      c.arc(a * 0.6, -b * 0.33, b * 0.26, 0, Math.PI * 2);
      c.fill();
      c.strokeStyle = "#37271b";
      c.lineWidth = 2;
      c.beginPath();
      c.moveTo(-7, 0);
      c.lineTo(7, 0);
      c.moveTo(0, -7);
      c.lineTo(0, 7);
      c.stroke();
      c.font = "650 " + Math.round(b * 0.27) + "px ui-monospace,monospace";
      c.fillText("01", -a + 15, b - 15);
    });
  }
  return {
    draw,
    canHighlight: "contours" in shape,
    dispose: () => canvas.remove(),
  };
}

function nextFrame(draw: () => void) {
  const id = globalThis.requestAnimationFrame(draw);
  return () => globalThis.cancelAnimationFrame(id);
}

// A slow display can skip intermediate pictures. The independent recorder
// still sees every accepted sample, including while no display is mounted.
export function repaint<T extends object>(
  observe: (show: (picture: T) => void) => Subscription,
  draw: (picture: T, light: number) => void,
  schedule: (paint: () => void) => () => void = nextFrame,
  now = () => performance.now(),
) {
  let lit: number | undefined;
  let latest: T | undefined;
  let cancel: (() => void) | undefined;
  function request() {
    if (!latest || cancel) return;
    cancel = schedule(() => {
      cancel = undefined;
      if (!latest) return;
      const light =
        lit === undefined ? 0 : Math.max(0, 1 - (now() - lit) / 200);
      if (!light) lit = undefined;
      draw(latest, light);
      if (light) request();
    });
  }
  const reader = observe((picture) => {
    latest = picture;
    request();
  });
  return {
    get failure() {
      return reader.failure;
    },
    resize: request,
    highlight() {
      lit = now();
      request();
    },
    cancelHighlight() {
      if (lit !== undefined) {
        lit = undefined;
        request();
      }
    },
    get glowing() {
      return lit !== undefined;
    },
    dispose() {
      reader.unsubscribe();
      lit = undefined;
      cancel?.();
      latest = undefined;
      cancel = undefined;
    },
  };
}
