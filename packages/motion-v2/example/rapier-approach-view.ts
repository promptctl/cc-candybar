import type { Outcome } from "@promptctl/candymotion";
import { loadRapier } from "@promptctl/candymotion/rapier";
import { approach } from "./rapier-approach.js";

async function mount(doc: Document) {
  const loading = doc.querySelector<HTMLElement>("#loading")!;
  const status = doc.querySelector<HTMLElement>("#status")!;
  const button = (id: string) =>
    doc.querySelector<HTMLButtonElement>("#" + id)!;
  const left = button("open-left");
  const right = button("open-right");
  const retry = button("retry");
  const other = button("open-other");
  const peer = button("kick-peer");
  const restart = button("restart");
  const repaint = button("repaint");
  const output = (id: string, value: number) => {
    doc.querySelector<HTMLOutputElement>("#" + id)!.value = String(value);
  };
  function place(id: string, pose: { x: number; y: number; vx: number }) {
    doc
      .querySelector<SVGGElement>("#" + id)!
      .setAttribute("transform", `translate(${pose.x} ${pose.y})`);
    output(
      id === "wing" ? "velocity" : "peer-velocity",
      Number(pose.vx.toFixed(6)),
    );
  }
  function shutter(id: string, present: boolean) {
    doc
      .querySelector<SVGGElement>("#" + id)!
      .setAttribute("visibility", present ? "visible" : "hidden");
  }

  const rapier = await loadRapier();
  let trial = approach(rapier);
  let state = trial.read();
  let mode: "ready" | "retry" | "stopped" = "ready";

  // The drawing and every counter come from the same accepted reading.
  function paint() {
    place("wing", state.wing);
    place("peer", state.peer);
    shutter("left-shutter", state.left);
    shutter("right-shutter", state.right);
    output("area", state.area);
    output("other-area", state.otherArea);
    output("tick", state.tick);
    output("revision", state.revision);
    output("drive", state.driveEvaluations);
    output("steps", state.nativeSteps);
    output("deliveries", state.deliveries);
    left.disabled = mode === "stopped" || !state.left;
    right.disabled = mode !== "ready" || state.left || !state.right;
    retry.disabled = mode !== "retry";
    other.disabled = mode === "stopped" || !state.otherArea;
    peer.disabled = mode === "stopped";
  }

  function act(edit: Outcome<unknown>, message: string) {
    // An accepted edit survives loss of the solver during the next interval.
    if (edit.accepted) state = trial.read();
    const result = edit.accepted ? trial.advance() : edit;
    if (result.accepted) state = trial.read();
    else if (result.cause === "numerical fault") mode = "stopped";
    status.textContent = result.accepted ? message : result.cause;
    paint();
  }

  function openLast(edit: Outcome<unknown>) {
    if (!edit.accepted && edit.cause === "incompatible endpoint") {
      mode = "retry";
      status.textContent =
        "Opening refused. The right shutter is still required. Retry to release it.";
      paint();
      return;
    }
    mode = "ready";
    act(edit, "The wing is clear.");
  }

  const start = "The wing is parked. Open the left shutter first.";
  left.onclick = () =>
    act(trial.openLeft(), "The right shutter still blocks the wing.");
  right.onclick = () => openLast(trial.openRight());
  retry.onclick = () => openLast(trial.retryRight());
  other.onclick = () =>
    act(trial.openOther(), "The other aperture opened independently.");
  peer.onclick = () => act(trial.kickPeer(), "The peer received its own push.");
  repaint.onclick = paint;
  restart.onclick = () => {
    const previous = trial;
    trial = approach(rapier);
    state = trial.read();
    previous.dispose();
    mode = "ready";
    status.textContent = start;
    paint();
  };
  doc.defaultView?.addEventListener("pagehide", (event) => {
    if (!event.persisted) trial.dispose();
  });
  paint();
  status.textContent = start;
  loading.hidden = true;
  repaint.disabled = restart.disabled = false;
}

if (typeof document !== "undefined")
  void mount(document).catch((error: unknown) => {
    document.querySelector<HTMLElement>("#loading")!.textContent =
      error instanceof Error
        ? error.message
        : "The live study could not start.";
  });
