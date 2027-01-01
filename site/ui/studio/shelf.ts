import { curveName, library } from "./curve-library";
import { preview } from "./gallery";
import { editShape } from "./editor";
import { rampAt, type Curve } from "./easing";
import { destination, shatterTrack, withCurve } from "./links";
import type { timeline } from "./transport";
import type { Instrument } from "./instrument";
import { initial, controls, player, mapped, type Take } from "./settings";
import { formatUnit } from "./controls";
import { $, btn, el, button, icon, stage, paint, fill } from "./ui";

function blank(width: number) {
  const canvas = el("canvas");
  canvas.width = width;
  canvas.height = width * 0.64;
  return canvas;
}
export function startingPoints(instrument: Instrument, load: (t: Take) => void) {
  const shelf = $("#recipes");
  const details = $("#recipeTip");
  const items = instrument.recipes.map((r) => {
    const take = initial(instrument, r),
      picture = blank(400);
    const item = button(r.name, () => {
      load(take);
      if (matchMedia("(max-width:850px)").matches) $(".bench").scrollIntoView({ block: "start" });
    });
    item.replaceChildren(picture, el("span", "", r.name));
    item.title = r.tip;
    shelf.append(item);
    paint(
      stage(picture),
      instrument.create(),
      player(instrument, take)(instrument.duration * 0.15),
    );
    return { item, take, r };
  });
  return (t: Take) => {
    let tip = "Pick a starting point to load its settings.";
    items.forEach(({ item, take, r }) => {
      const matches =
        JSON.stringify([t.seed, t.values, t.ramps]) ===
        JSON.stringify([take.seed, take.values, take.ramps]);
      item.ariaPressed = String(matches);
      if (matches) tip = r.tip;
    });
    details.textContent = tip;
  };
}
export function motionShelf(
  scenes: Instrument[],
  current: Instrument,
  apply: (curve: Curve) => void,
  clock: ReturnType<typeof timeline>,
) {
  const root = $("#relay");
  root.innerHTML =
    '<div class="section-title"><h2>One curve, different instruments</h2><span>Scrub all three tracks together. Open a card to apply the curve to that demo.</span></div>';
  const graphList = el("div", "curve-cards"),
    grid = el("div", "linked"),
    line = el("div", "timeline");
  const title = el("strong"),
    slider = el("input"),
    percent = el("output");
  slider.type = "range";
  slider.min = "0";
  slider.max = "1000";
  slider.value = "230";
  slider.setAttribute("aria-label", "Compare motion at progress");
  line.append(title, slider, percent);
  root.append(graphList, line, grid);
  let chosen: Curve = library["In Out Cubic"];
  let follow = false,
    visible = false,
    last = -1;
  const toggle = button(
    "Play comparison",
    () => {
      if (follow) {
        follow = false;
        clock.seek(clock.time);
      } else {
        clock.seek((slider.valueAsNumber / 1000) * current.duration);
        btn("play").click();
        follow = true;
      }
      update();
    },
    "bare",
    "play",
  );
  line.prepend(toggle);
  function update() {
    toggle.title = toggle.ariaLabel = follow ? "Pause comparison" : "Play comparison";
    toggle.replaceChildren(icon(follow ? "pause" : "play"));
  }
  new IntersectionObserver(([entry]) => {
    visible = entry!.isIntersecting;
  }).observe(root);
  const choices = ["Linear", "In Out Cubic", "Out Expo", "Anticipate", "Spring", "Float"] as const;
  const cards = choices.map((name) => {
    const b = button(name, () => select(library[name]));
    preview(b, library[name]);
    graphList.append(b);
    return b;
  });
  const customize = button(
    "Edit curve",
    () => {
      editShape(chosen, select);
    },
    "outline",
    "curve",
  );
  graphList.append(customize);
  function track(title: string, color: string, caption: string, open: () => void) {
    const canvas = blank(600), reading = el("strong");
    const info = el("div", "card-info"), name = el("div", "open-title", title);
    name.append(icon("arrow"));
    info.append(name, reading);
    const card = button("Apply to " + title, open, "preview");
    card.style.setProperty("--color", color);
    card.replaceChildren(canvas, info, el("p", "", caption));
    grid.append(card);
    return { context: stage(canvas), reading };
  }
  const shatter = destination("shatter");
  const burst = track(shatter.title, "#ff985f",
    `Burst energy · ${shatterTrack.from} → ${shatterTrack.to}×`,
    () => location.href = withCurve(shatter.file, chosen));
  const previews = scenes.map((scene) => {
    const { key, from, to } = scene.motion;
    const c = controls(scene).find((c) => c.key === key);
    if (c?.kind !== "range") throw Error("Choose a continuous input.");
    const { context, reading } = track(scene.title, scene.accent,
      c.label + " · " + from + " → " + to + formatUnit(c.unit), () => {
        if (current === scene) {
          apply(chosen);
          $(".bench").scrollIntoView({ block: "start" });
        } else location.href = withCurve(scene.file, chosen);
      });
    const render = scene.create();
    let sample = player(scene, mapped(scene, chosen));
    return {
      choose() {
        sample = player(scene, mapped(scene, chosen));
      },
      show(p: number) {
        const f = sample(scene.duration * p);
        paint(context, render, f);
        reading.textContent = Number(f.get(key).toFixed(2)) + formatUnit(c.unit);
      },
    };
  });
  function show() {
    const t = slider.valueAsNumber / 1000;
    fill(slider);
    percent.textContent = (t * 100).toFixed(1) + "%";
    burst.reading.textContent = burstPlot(burst.context, chosen, t);
    for (const p of previews) p.show(t);
  }
  function select(curve: Curve) {
    chosen = curve;
    const name = curveName(curve);
    title.textContent = name;
    for (const card of cards) card.ariaPressed = String(card.title === name);
    for (const p of previews) p.choose();
    show();
  }
  let pending = false;
  slider.oninput = () => {
    if (follow) {
      follow = false;
      clock.seek(clock.time);
      update();
    }
    if (!pending)
      requestAnimationFrame(() => {
        pending = false;
        show();
      });
    pending = true;
  };
  select(chosen);
  return {
    select,
    tick(progress: number) {
      if (!follow) return;
      if (!visible || !clock.playing) {
        follow = false;
        update();
        return;
      }
      const n = Math.round(progress * 1000);
      if (n !== 1000 && Math.abs(n - last) < 1000 / (24 * current.duration)) return;
      last = n;
      slider.value = String(n);
      show();
    },
  };
}

// Plot the control signal at exit progress. The real WebGL stage stays in
// Shatter, where the fitted bar determines how many segments actually break.
function burstPlot(ctx: CanvasRenderingContext2D, curve: Curve, progress: number) {
  const ramp = { curve, to: shatterTrack.to };
  const energy = (p: number) => rampAt(shatterTrack.from, ramp, p);
  const trace = Array.from({ length: 49 }, (_, i) => energy(i / 48));
  const min = Math.min(0, ...trace), max = Math.max(...trace);
  const y = (level: number) => 538 - 408 * (level - min) / (max - min);
  ctx.fillStyle = "#10111a";
  ctx.fillRect(0, 0, 1000, 640);
  ctx.font = '600 32px "Space Grotesk"';
  ctx.fillStyle = "#ffa774";
  ctx.fillText("BURST ENERGY", 64, 75);
  ctx.fillStyle = "#999bad";
  ctx.fillText("First exit", 64, 598);
  ctx.fillText("Last exit", 806, 598);
  for (const [i, level] of trace.entries()) {
    const x = 64 + 18 * i;
    ctx.fillStyle = i / 48 <= progress ? "#ff985f" : "#48333a";
    ctx.fillRect(x, y(level), 10, y(0) - y(level));
  }
  const x = 69 + progress * 864;
  ctx.fillStyle = "#fff3ea";
  ctx.fillRect(x - 2, 105, 4, 439);
  ctx.beginPath();
  ctx.arc(x, y(energy(progress)), 14, 0, Math.PI * 2);
  ctx.fill();
  return Number(energy(progress).toFixed(4)) + "×";
}
