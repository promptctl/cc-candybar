interface Transform {
  readonly x: number;
  readonly y: number;
  readonly angle: number;
}
interface Rectangle {
  readonly halfWidth: number;
  readonly halfHeight: number;
}
interface Drawing {
  readonly box: Transform;
  readonly support: Transform;
  readonly revision: number;
  readonly tick: number;
}
export function presenter(
  container: HTMLElement,
  [shape, base]: readonly [Rectangle, Rectangle],
) {
  const canvas = document.createElement("canvas");
  canvas.style.cssText = "width:100%;height:100%;display:block";
  canvas.setAttribute("aria-label", "Marked amber box above a fixed platform");
  container.replaceChildren(canvas);
  const context = canvas.getContext("2d")!;
  function draw({ box, support, revision, tick }: Drawing) {
    const w = container.clientWidth,
      h = container.clientHeight;
    if (!w || !h) return;
    const scale = Math.min(w / 4.7, h / 4),
      ratio = window.devicePixelRatio;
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
    function place(
      p: Transform,
      shape: Rectangle,
      paint: (a: number, b: number) => void,
    ) {
      c.save();
      c.translate(p.x * scale, -p.y * scale);
      c.rotate(-p.angle);
      paint(shape.halfWidth * scale, shape.halfHeight * scale);
      c.restore();
    }
    place(support, base, (a, b) => {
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
    place(box, shape, (a, b) => {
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
  return { draw, dispose: () => canvas.remove() };
}

// A slow display can skip intermediate pictures. The independent recorder
// still sees every accepted sample, including while no display is mounted.
export function repaint<T extends object>(
  draw: (picture: T) => void,
  schedule: (paint: () => void) => () => void,
) {
  let latest: T | undefined;
  let cancel: (() => void) | undefined;
  function request() {
    if (!latest || cancel) return;
    cancel = schedule(() => {
      cancel = undefined;
      if (latest) draw(latest);
    });
  }
  return {
    show(picture: T) {
      latest = picture;
      request();
    },
    resize: request,
    dispose() {
      cancel?.();
      latest = undefined;
      cancel = undefined;
    },
  };
}
