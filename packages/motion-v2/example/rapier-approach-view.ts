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
  let refused = false;

  // The drawing and every counter come from the same accepted reading.
  function paint() {
    const state = trial.read();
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
    left.disabled = !state.left;
    right.disabled = state.left || !state.right || refused;
    retry.disabled = !refused;
    other.disabled = !state.otherArea;
  }

  function act(edit: Outcome<unknown>, message: string) {
    const result = edit.accepted ? trial.advance() : edit;
    status.textContent = result.accepted ? message : result.cause;
    paint();
  }

  function openLast(edit: Outcome<unknown>) {
    refused = !edit.accepted && edit.cause === "incompatible endpoint";
    if (refused) {
      status.textContent =
        "Opening refused. The right shutter is still required. Retry to release it.";
      paint();
      return;
    }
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
    previous.dispose();
    refused = false;
    status.textContent = start;
    paint();
  };
  doc.defaultView?.addEventListener("pagehide", (event) => {
    if (!event.persisted) trial.dispose();
  });
  paint();
  status.textContent = start;
  loading.hidden = true;
  for (const control of [peer, repaint, restart]) control.disabled = false;
}

if (typeof document !== "undefined")
  void mount(document).catch((error: unknown) => {
    document.querySelector<HTMLElement>("#loading")!.textContent =
      error instanceof Error
        ? error.message
        : "The live study could not start.";
  });
