import type { Outcome } from "@promptctl/candymotion";
import { loadRapier } from "@promptctl/candymotion/rapier";
import { mark } from "./glasswing-view.js";
import { fixedMaterialStudy } from "./rapier-magnetic-materials.js";

type Fork = Awaited<ReturnType<typeof loadRapier>>;
type FixedReading = ReturnType<ReturnType<typeof fixedMaterialStudy>["read"]>;

function plot(doc: Document, { x, force }: Pick<FixedReading, "x" | "force">) {
  const scene = doc.createDocumentFragment();
  // Zoom in discrete steps so a moving piece keeps moving on the ruler.
  const zoom = Math.max(1, Math.abs(x - 0.5) / 0.016);
  const span = 0.02 * 2 ** Math.ceil(Math.log2(zoom));
  const position = 400 + ((x - 0.5) / span) * 330;
  for (let i = -4; i <= 4; i++) {
    const cx = 400 + (i * 330) / 4;
    const line = mark(doc, "line", "grid", {
      x1: cx,
      x2: cx,
      y1: 40,
      y2: 166,
    });
    line.setAttribute("stroke", i === 0 ? "#738a95" : "#33434b");
    scene.append(line);
    if (i % 2 === 0) {
      const label = mark(doc, "text", "", { x: cx, y: 209 });
      label.setAttribute("text-anchor", "middle");
      label.setAttribute("fill", "#c0d7dc");
      label.setAttribute("font-size", "24");
      label.textContent = (0.5 + (i * span) / 4).toFixed(3) + " m";
      scene.append(label);
    }
  }

  const rail = mark(doc, "rect", "", {
    x: 44,
    y: 112,
    width: 712,
    height: 6,
    rx: 3,
  });
  rail.setAttribute("fill", "#425962");
  const tile = mark(doc, "g", "piece", {});
  tile.setAttribute("transform", `translate(${position} 115)`);
  const body = mark(doc, "rect", "", {
    x: -40,
    y: -20,
    width: 80,
    height: 40,
    rx: 7,
  });
  body.setAttribute("fill", "#60e2cd");
  const centre = mark(doc, "rect", "", { x: -2, y: -20, width: 4, height: 40 });
  centre.setAttribute("fill", "#11242b");
  tile.append(body, centre);
  if (force !== 0) {
    const arrow = mark(doc, "path", "force", {});
    arrow.setAttribute("fill", "#ffbf6d");
    arrow.setAttribute("transform", `scale(${Math.sign(force)} 1)`);
    arrow.setAttribute("d", "M0 -63 H72 V-74 L98 -59 72 -44 V-55 H0Z");
    tile.append(arrow);
  }
  scene.append(rail, tile);
  doc.getElementById("fixed-scene")!.replaceChildren(scene);
}

function fixedTrial(doc: Document, fork: Fork) {
  const get = (name: string) => doc.getElementById("fixed-" + name)!;
  const button = (name: string) => get(name) as HTMLButtonElement;
  const step = button("step");
  const reverse = button("reverse");
  const off = button("off");
  const impulse = button("impulse");
  const reset = button("reset");
  const status = get("status");
  const comparison = get("comparison");
  let study = fixedMaterialStudy(fork);
  let state = study.read();
  const start = "Step to apply the measured force for 100 ms.";
  const strength = state.gradient;

  function present(message: string, finished = false) {
    const { tick, revision, steps, gradient, force, x, vx, receipts } = state;
    get("tick").textContent = String(tick);
    get("revision").textContent = String(revision);
    get("steps").textContent = String(steps);
    get("gradient").textContent = String(gradient);
    get("force").textContent = String(force);
    get("x").textContent = x.toFixed(5);
    get("vx").textContent = vx.toFixed(4);
    get("receipts").textContent = receipts.length
      ? receipts
          .map(
            (r) => `${r.source} ${r.value > 0 ? "+" : ""}${r.value} ${r.unit}`,
          )
          .join(" · ")
      : "No load delivered.";
    plot(doc, state);
    status.textContent = message;
    reverse.textContent =
      gradient === 0 ? "Restore gradient" : "Reverse gradient";
    comparison.hidden = true;
    step.disabled = reverse.disabled = finished;
    off.disabled = impulse.disabled = finished || gradient === 0;
  }

  function finish(result: Outcome<unknown>, message: string) {
    state = study.read();
    if (result.accepted) present(message);
    else present(`Refused — ${result.cause}. Restart to begin again.`, true);
  }
  step.onclick = () => finish(study.advance(), "Advanced one interval.");
  reverse.onclick = () =>
    finish(
      study.setGradient(state.gradient === 0 ? strength : -state.gradient),
      "The meter changed. Step to apply the new force.",
    );
  off.onclick = () =>
    finish(
      study.setGradient(0),
      "The meter reads zero. The piece keeps its velocity.",
    );

  function restart() {
    study.dispose();
    study = fixedMaterialStudy(fork);
    state = study.read();
    present(start);
  }
  reset.onclick = restart;

  // Both trials start at rest at the same selected gradient. They each
  // integrate one interval, even after a long run in the interactive trial.
  impulse.onclick = () => {
    const { gradient } = state;
    const continuous = fixedMaterialStudy(fork);
    try {
      const selected = continuous.setGradient(gradient);
      const result = selected.accepted ? continuous.advance() : selected;
      if (!result.accepted) {
        status.textContent = `Comparison refused — ${result.cause}.`;
        return;
      }
      const steady = continuous.read();
      restart();
      const edited = study.setGradient(gradient);
      const fired = edited.accepted ? study.impulseOnce() : edited;
      if (!fired.accepted) {
        finish(fired, "");
        return;
      }
      state = study.read();
      present(
        "The meter still reads force. Only the start impulse was delivered.",
        true,
      );
      comparison.textContent =
        `After 100 ms from rest, continuous force reached ${steady.x.toFixed(5)} m at ${steady.vx.toFixed(4)} m/s. ` +
        `The impulse reached ${state.x.toFixed(5)} m at ${state.vx.toFixed(4)} m/s.`;
      comparison.hidden = false;
    } finally {
      continuous.dispose();
    }
  };
  present(start);
  reset.disabled = false;
  return () => study.dispose();
}

async function mount(doc: Document) {
  const fork = await loadRapier();
  const dispose = fixedTrial(doc, fork);
  window.addEventListener("pagehide", (event) => {
    if (!event.persisted) dispose();
  });
  doc.getElementById("loading")!.hidden = true;
}

if (typeof document !== "undefined")
  void mount(document).catch((error: unknown) => {
    document.getElementById("loading")!.textContent =
      error instanceof Error
        ? error.message
        : "The materials study could not start.";
  });
