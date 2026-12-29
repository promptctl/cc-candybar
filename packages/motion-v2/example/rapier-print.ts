import { loadRapier } from "@promptctl/candymotion/rapier";
import { study } from "./rapier-study.js";
import type { PartPicture } from "./rapier-pair.js";
import { counted, nativeCost } from "./rapier-counters.js";
import { presenter, repaint } from "./rapier-view.js";
import { result } from "./result.js";

const R = await loadRapier();
function trial(ink: string, visible: boolean, changing: boolean) {
  const cost = nativeCost();
  const run = study({ ...R, ...counted(R, () => cost) }, 0, ink);
  const samples: PartPicture[] = [];
  const log = run.observe((p) => samples.push(p));
  const pane = visible ? globalThis.document?.createElement("div") : undefined;
  if (pane) {
    pane.style.cssText =
      "position:absolute;right:110%;width:1100px;height:600px";
    pane.ownerDocument.body.append(pane);
  }
  const display = pane && presenter(pane, run.shapes);
  let pending: (() => void) | undefined;
  let paints = 0;
  let u = 0,
    v = 0;
  const paint = visible
    ? repaint(
        run.observe,
        (p) => {
          const latest = run.read();
          if (p.box !== latest.box || p.support !== latest.support)
            throw Error("old picture");
          paints++;
          display?.draw(p);
          if (!pane) return;
          const canvas = pane.querySelector("canvas");
          if (!canvas) throw Error("missing canvas");
          if (
            canvas.dataset.tick !== String(p.tick) ||
            canvas.dataset.revision !== String(p.revision)
          )
            throw Error("stale canvas");
          if (p.box) {
            const { x, y, angle } = p.box;
            // Original source point (3.5,2) minus the physical centre (19/6,2).
            u = 550 + 60 * (x + Math.cos(angle) / 3);
            v = 486 - 60 * (y + Math.sin(angle) / 3);
          }
          // After withdrawal the last printed spot must also disappear.
          const pixel = canvas
            .getContext("2d")!
            .getImageData(
              (u * canvas.width) / 1100,
              (v * canvas.height) / 600,
              1,
              1,
            ).data;
          const printed =
            "#" +
            Array.from(pixel.slice(0, 3), (n) =>
              n.toString(16).padStart(2, "0"),
            ).join("");
          if ((printed === ink) !== !!p.box)
            throw Error("wrong ink or position");
        },
        (draw) => {
          pending = draw;
          return () => {
            pending = undefined;
          };
        },
      )
    : undefined;
  function flush() {
    const render = pending;
    pending = undefined;
    render?.();
  }
  result(run.advance(300));
  flush();
  if (changing) {
    result(run.speed(300, 0.5));
    result(run.speed(1300, 1));
  }
  const delay = changing ? 500 : 0;
  result(run.advance(5900 + delay));
  flush();
  if (!run.read().box?.sleeping || run.time.wake || cost.steps !== 407)
    throw Error("missed first rest");
  result(run.strike(6000 + delay));
  result(run.advance(6460 + delay));
  flush();
  result(run.advance(10900 + delay));
  flush();
  if (!run.read().box?.sleeping || run.time.wake || Number(cost.steps) !== 801)
    throw Error("missed second rest");
  result(run.withdraw(11000 + delay));
  result(run.advance(11010 + delay));
  flush();
  if (
    run.read().box ||
    !run.read().support ||
    log.failure ||
    paint?.failure ||
    paints !== (visible ? 5 : 0)
  )
    throw Error("withdrawal");
  paint?.dispose();
  display?.dispose();
  pane?.remove();
  run.dispose();
  const hits = samples.flatMap((p) =>
    p.contacts
      .filter((c) => c.kind === "solved" && c.began)
      .map((c) => c.interval.end.value),
  );
  if (hits.join() !== "60,672") throw Error("impact order");
  return JSON.stringify([samples, cost]);
}
const blue = "#005b80";
const headless = trial(blue, false, false);
for (const ink of [blue, "#b92542"])
  if (trial(ink, true, true) !== headless)
    throw Error("presentation changed the run");
