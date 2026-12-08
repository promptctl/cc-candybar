export {};

// [LAW:locality-or-seam] The panel owns pixel motion. Its transparent canvas
// survives frame replacement while the runs underneath own every click.
function mountPrismWake(
  canvas: HTMLCanvasElement,
  ink: CanvasRenderingContext2D,
) {
  const lifetime = 580;
  const colors = ["#35e9ff", "#ff64d8", "#ffc96a"];
  const motion = matchMedia("(prefers-reduced-motion: reduce)");
  const trail: Array<{ x: number; y: number; time: number; distance: number }> =
    [];
  let frame = 0;

  function clear() {
    cancelAnimationFrame(frame);
    frame = 0;
    trail.length = 0;
    ink.clearRect(0, 0, canvas.clientWidth, canvas.clientHeight);
  }

  // [LAW:no-ambient-temporal-coupling] Sample age drives both the braid and
  // its expiry. The last repaint clears the glass and releases the clock.
  function paint(now: number) {
    frame = 0;
    const width = canvas.clientWidth;
    const height = canvas.clientHeight;
    const scale = window.devicePixelRatio;
    if (
      canvas.width !== Math.round(width * scale) ||
      canvas.height !== Math.round(height * scale)
    ) {
      canvas.width = Math.round(width * scale);
      canvas.height = Math.round(height * scale);
    }
    ink.setTransform(scale, 0, 0, scale, 0, 0);
    ink.clearRect(0, 0, width, height);
    while (trail[0] && now - trail[0].time >= lifetime) trail.shift();
    const tip = trail[trail.length - 1];
    const tail = trail[0];
    if (!tip || !tail || tip === tail) return;
    const fade = 1 - Math.max(0, now - tip.time) / lifetime;
    ink.lineCap = "round";
    ink.lineJoin = "round";
    colors.forEach((color, strand) => {
      ink.beginPath();
      trail.forEach((point, i) => {
        const before = trail[i - 1] ?? point;
        const after = trail[i + 1] ?? point;
        const dx = after.x - before.x;
        const dy = after.y - before.y;
        const length = Math.hypot(dx, dy) || 1;
        const behind = tip.distance - point.distance;
        const spread = Math.min(8, height * 0.28, behind * 0.18);
        const wave =
          spread *
          Math.sin(
            behind / 23 - (now - point.time) / 120 + (strand * 2 * Math.PI) / 3,
          );
        const x = point.x - (wave * dy) / length;
        const y = point.y + (wave * dx) / length;
        if (i === 0) ink.moveTo(x, y);
        else ink.lineTo(x, y);
      });
      const light = ink.createRadialGradient(
        tip.x,
        tip.y,
        0,
        tip.x,
        tip.y,
        tip.distance - tail.distance,
      );
      light.addColorStop(0, "#fffcf1");
      light.addColorStop(0.08, color);
      light.addColorStop(0.55, color + "c0");
      light.addColorStop(1, color + "00");
      ink.strokeStyle = light;
      ink.lineWidth = 4;
      ink.globalAlpha = 0.17 * fade;
      ink.stroke();
      ink.lineWidth = 1.25;
      ink.globalAlpha = 0.95 * fade;
      ink.stroke();
    });
    ink.globalAlpha = 1;
    frame = requestAnimationFrame(paint);
  }

  document.documentElement.addEventListener("pointerenter", clear);
  document.addEventListener("visibilitychange", clear);
  motion.addEventListener("change", clear);
  document.addEventListener("pointermove", (event) => {
    if (motion.matches || document.hidden) return;
    const x = event.clientX;
    const y = event.clientY;
    const now = event.timeStamp;
    const last = trail[trail.length - 1];
    if (!last || now - last.time >= lifetime) {
      trail.length = 0;
      trail.push({ x, y, time: now, distance: 0 });
      return;
    }
    const dx = x - last.x;
    const dy = y - last.y;
    const distance = Math.hypot(dx, dy);
    if (distance < 2) return;
    // Interpolate a fast sweep so the strands still curve between OS events.
    const steps = Math.ceil(distance / 6);
    for (let i = 1; i <= steps; i++) {
      const t = i / steps;
      trail.push({
        x: last.x + dx * t,
        y: last.y + dy * t,
        time: last.time + (now - last.time) * t,
        distance: last.distance + distance * t,
      });
    }
    if (!frame) frame = requestAnimationFrame(paint);
  });
}

{
  const canvas = document.getElementById("prism-wake");
  if (!(canvas instanceof HTMLCanvasElement))
    throw new Error("Missing prism wake canvas");
  const ink = canvas.getContext("2d");
  if (ink) mountPrismWake(canvas, ink);
}
