import type { Outcome } from "@promptctl/candymotion";
import { loadRapier } from "@promptctl/candymotion/rapier";
import { mark } from "./glasswing-view.js";
import { fixedMaterialStudy } from "./rapier-magnetic-materials.js";
import { magneticMaterialsStudy } from "./rapier-induced-materials.js";

type Fork = Awaited<ReturnType<typeof loadRapier>>;
type FixedReading = ReturnType<ReturnType<typeof fixedMaterialStudy>["read"]>;

interface Lane {
  readonly x: number;
  readonly force?: number;
  readonly name: string;
  readonly colour: string;
}

function plot(doc: Document, target: HTMLElement, lanes: readonly Lane[]) {
  const scene = doc.createDocumentFragment();
  const single = lanes.length === 1;
  const origin = single ? 400 : 465;
  const width = single ? 330 : 265;
  const bottom = single ? 166 : 320;
  const range = single ? 0.02 : 0.06;
  // Zoom in discrete steps so a moving piece keeps moving on the ruler.
  const extent = Math.max(...lanes.map(({ x }) => Math.abs(x - 0.5)));
  const zoom = Math.max(1, extent / (0.8 * range));
  const span = range * 2 ** Math.ceil(Math.log2(zoom));
  function text(x: number, y: number, value: string, colour: string) {
    const label = mark(doc, "text", "", { x, y });
    label.setAttribute("text-anchor", "middle");
    label.setAttribute("fill", colour);
    label.setAttribute("font-size", "24");
    label.textContent = value;
    scene.append(label);
  }
  for (let i = -4; i <= 4; i++) {
    const cx = origin + (i * width) / 4;
    const line = mark(doc, "line", "grid", {
      x1: cx,
      x2: cx,
      y1: 30,
      y2: bottom,
    });
    line.setAttribute("stroke", i === 0 ? "#738a95" : "#33434b");
    scene.append(line);
    if (i % 2 === 0)
      text(
        cx,
        bottom + 43,
        (0.5 + (i * span) / 4).toFixed(3) + " m",
        "#c0d7dc",
      );
  }
  lanes.forEach(({ name, colour, x, force }, i) => {
    const position = origin + ((x - 0.5) / span) * width;
    const y = single ? 115 : 76 + i * 105;
    if (!single) text(82, y + 8, name, colour);
    const rail = mark(doc, "rect", "", {
      x: origin - width - 26,
      y: y - 3,
      width: 2 * width + 52,
      height: 6,
      rx: 3,
    });
    rail.setAttribute("fill", "#425962");
    const tile = mark(doc, "g", "piece", {});
    tile.setAttribute("transform", `translate(${position} ${y})`);
    const body = mark(doc, "rect", "", {
      x: -40,
      y: -20,
      width: 80,
      height: 40,
      rx: 7,
    });
    body.setAttribute("fill", colour);
    const centre = mark(doc, "rect", "", {
      x: -2,
      y: -20,
      width: 4,
      height: 40,
    });
    centre.setAttribute("fill", "#11242b");
    tile.append(body, centre);
    if (force !== undefined && force !== 0) {
      const arrow = mark(doc, "path", "force", {});
      arrow.setAttribute("fill", single ? "#ffbf6d" : colour);
      const size = single ? 1 : 0.75;
      arrow.setAttribute(
        "transform",
        `scale(${Math.sign(force) * size} ${size})`,
      );
      arrow.setAttribute("d", "M0 -63 H72 V-74 L98 -59 72 -44 V-55 H0Z");
      tile.append(arrow);
    }
    scene.append(rail, tile);
  });
  target.replaceChildren(scene);
}

const fixedPiece = { name: "Fixed", colour: "#60e2cd" };
function loads(receipts: FixedReading["receipts"]) {
  return receipts.length
    ? receipts
        .map(
          ({ source, value, unit }) =>
            `${source} ${value > 0 ? "+" : ""}${Number(value.toPrecision(6))} ${unit}`,
        )
        .join(" · ")
    : "No load delivered.";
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
    get("receipts").textContent = loads(receipts);
    plot(doc, get("scene"), [{ ...fixedPiece, x, force }]);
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

function inducedTrial(doc: Document, fork: Fork) {
  const get = (name: string) => doc.getElementById("induced-" + name)!;
  const button = (name: string) => get(name) as HTMLButtonElement;
  const step = button("step");
  const reverse = button("reverse");
  const bias = get("bias") as HTMLSelectElement;
  const off = button("off");
  const reset = button("reset");
  const attempt = button("attempt");
  const retry = button("retry");
  const proposal = get("proposal");
  const start = "Reverse the coil and compare the two force readings.";
  let study = magneticMaterialsStudy(fork);

  function present(
    message: string,
    mode: "ready" | "owed" | "stopped" = "ready",
  ) {
    const reading = study.read();
    const {
      tick,
      revision,
      steps,
      owed,
      remainder,
      current,
      flux,
      gradient,
      fixedForce,
      inducedForce,
      attemptedX,
      receipts,
    } = reading;
    for (const [name, value] of Object.entries({
      tick,
      revision,
      steps,
      owed,
      remainder,
      current,
      gradient,
    }))
      get(name).textContent = String(value);
    for (const [name, value] of Object.entries({
      flux,
      "fixed-force": fixedForce,
      "induced-force": inducedForce,
    }))
      get(name).textContent = String(Number(value.toPrecision(6)));
    for (const name of ["fixed", "induced", "inert"] as const) {
      get(name + "-x").textContent = reading[name].x.toFixed(5);
      get(name + "-vx").textContent = reading[name].vx.toFixed(6);
    }
    get("receipts").textContent = loads(receipts);
    plot(doc, get("scene"), [
      { ...fixedPiece, x: reading.fixed.x, force: fixedForce },
      {
        name: "Induced",
        colour: "#ffbf6d",
        x: reading.induced.x,
        force: inducedForce,
      },
      { name: "Brass", colour: "#c3adff", x: reading.inert.x },
    ]);

    get("status").textContent = message;
    if (mode === "owed" && attemptedX !== undefined) {
      proposal.textContent = `Rejected position ${attemptedX.toFixed(5)} m. The diagram shows accepted tick ${tick}.`;
      proposal.hidden = false;
    } else proposal.hidden = true;
    bias.value = String(reading.bias);
    step.disabled = attempt.disabled = bias.disabled = mode !== "ready";
    off.disabled = reverse.disabled = mode !== "ready" || current === 0;
    retry.disabled = mode !== "owed";
  }

  function act(result: Outcome<unknown>, message: string) {
    if (result.accepted) present(message);
    else
      present(`Refused — ${result.cause}. Restart to begin again.`, "stopped");
  }
  function fresh(mode: "compare" | "retry") {
    study.dispose();
    study = magneticMaterialsStudy(fork, mode);
  }
  step.onclick = () =>
    act(
      study.advance(),
      "Step accepted. Receipts show the loads at the start of this interval.",
    );
  reverse.onclick = () =>
    act(study.reverse(), "Coil reversed. The uniform bias stayed the same.");
  bias.onchange = () =>
    act(
      study.setBias(Number(bias.value)),
      "Bias changed. The field gradient stayed the same.",
    );
  off.onclick = () =>
    act(study.turnOff(), "The coil is off. Step to see the pieces coast.");
  reset.onclick = () => {
    fresh("compare");
    present(start);
  };
  attempt.onclick = () => {
    fresh("retry");
    const result = study.attempt();
    if (!result.accepted && result.cause === "incompatible endpoint")
      present(
        "The second step was refused. Correct the bias to retry it.",
        "owed",
      );
    else act(result, "Trial complete.");
  };
  retry.onclick = () =>
    act(
      study.correctBiasAndRetry(),
      "Accepted the owed step with a −0.5 T bias and no additional elapsed time.",
    );
  present(start);
  reset.disabled = false;
  return () => study.dispose();
}

async function mount(doc: Document) {
  const fork = await loadRapier();
  const fixed = fixedTrial(doc, fork);
  const induced = inducedTrial(doc, fork);
  window.addEventListener("pagehide", (event) => {
    if (!event.persisted) {
      fixed();
      induced();
    }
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
