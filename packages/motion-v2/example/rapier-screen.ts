import { presenter, repaint } from "./rapier-view.js";
import { current } from "@promptctl/candymotion";
import { loadRapier } from "@promptctl/candymotion/rapier";
import {
  stage,
  flight,
  installation,
  clearance,
  type Picture,
} from "./rapier-stage.js";
import { block, copyStrike, strike } from "./rapier-fixture.js";
import { result } from "./result.js";

const R = await loadRapier();
function run(mode: "headless" | "visible" | "interrupt") {
  let count = 0;
  class Counted extends R.World {
    override step() {
      super.step();
      count++;
    }
  }
  const installed = installation({ ...R, World: Counted });
  const panel = stage(installed, 0);
  const accepted: Picture[] = [];
  const data = flight();
  const observer = panel.observe(data.record);
  const recorder = panel.observe((p) => accepted.push(p));
  const drawings: Picture[] = [];
  const attach = () => panel.observe((p) => drawings.push(p));
  let view = mode === "headless" ? undefined : attach();
  result(panel.advance(220));
  if (mode === "interrupt") view?.unsubscribe();
  result(panel.advance(600));
  if (
    accepted.find((p) => clearance(p) <= 0)?.tick !== 55 ||
    data.response !== 56 ||
    accepted[56]!.box.vy <= accepted[55]!.box.vy
  )
    throw Error("no accepted impact");
  if (mode === "interrupt") {
    if (drawings.at(-1)?.tick !== 22) throw Error("paint while detached");
    view = attach();
    if (
      drawings.at(-1)?.tick !== 60 ||
      drawings.at(-1)?.box !== panel.read().box
    )
      throw Error("stale reattach");
  }
  result(panel.advance(1140));
  const rest = panel.read();
  if (
    !rest.box.sleeping ||
    panel.time.wake ||
    rest.tick !== 114 ||
    count !== 114
  )
    throw Error("first rest");
  if (mode === "headless") {
    result(panel.time.advance(85));
    result(
      installed.world.edit((d) =>
        d.submit(
          installed.solver,
          "strike",
          strike(rest.box.id, rest.box.x, rest.box.y, 8),
          copyStrike,
        ),
      ),
    );
  } else result(panel.strike(1990));
  if (
    panel.read().tick !== 199 ||
    count !== 114 ||
    panel.read().box !== rest.box
  )
    throw Error("retroactive strike");
  const first =
    mode === "headless" ? panel.time.advance(1) : panel.advance(2000);
  result(first);
  const hit = panel.read();
  if (
    hit.tick !== 200 ||
    first.transfers.length !== 1 ||
    Number(count) !== 115 ||
    hit.box.spin <= 0 ||
    hit.box.y <= rest.box.y
  )
    throw Error("first interval");
  const end =
    mode === "headless" ? panel.time.advance(146) : panel.advance(3460);
  result(end);
  const landing = accepted.find((p) => p.tick > 200 && clearance(p) <= 0);
  const last = panel.read();
  if (
    !landing ||
    landing.tick !== 280 ||
    observer.failure ||
    Number(data.response) !== 281 ||
    !last.box.sleeping ||
    panel.time.wake ||
    Number(count) !== 261 ||
    end.transfers.length ||
    recorder.failure ||
    view?.failure
  )
    throw Error("second rest");
  if (mode === "headless" ? drawings.length : drawings.at(-1)?.box !== last.box)
    throw Error("final picture");
  panel.dispose();
  return JSON.stringify(accepted);
}
const reference = run("headless");
if (run("visible") !== reference || run("interrupt") !== reference)
  throw Error("view changed motion");

// Repaint between rejection and retry. Change the pending input so that
// the rejected picture differs from both accepted pictures.
{
  const installed = installation(R);
  const { world, poses } = installed;
  const body = result(world.read(poses)).member(block)!;
  const panel = stage(installed, 0);
  result(panel.advance(530));
  const paints: Picture[] = [];
  const container = globalThis.document?.createElement("div");
  if (container) {
    container.style.cssText =
      "width:960px;height:480px;position:absolute;left:-1100px";
    container.ownerDocument.body.append(container);
  }
  const display = container && presenter(container, panel.shapes);
  const painted: string[] = [];
  function draw(p: Picture) {
    paints.push(p);
    display?.draw(p);
    const canvas = container?.querySelector("canvas");
    if (!canvas) return;
    painted.push(canvas.toDataURL());
    const { x, y, angle } = p.box;
    // A mark at (0.60, 0.165) in the local metre frame, projected
    // independently from the accepted rigid pose.
    const px =
      480 + 120 * (x + 0.6 * Math.cos(angle) - 0.165 * Math.sin(angle));
    const py =
      480 * 0.81 - 120 * (y + 0.6 * Math.sin(angle) + 0.165 * Math.cos(angle));
    const pixel = canvas
      .getContext("2d")!
      .getImageData(
        px * globalThis.devicePixelRatio,
        py * globalThis.devicePixelRatio,
        1,
        1,
      ).data;
    if (
      pixel.join() !== "55,39,27,255" ||
      canvas.dataset.tick !== String(p.tick) ||
      canvas.dataset.revision !== String(p.revision)
    )
      throw Error("projected mark");
  }
  const listener = panel.observe(draw);
  let rejected: number | undefined;
  let refuse = true;
  result(
    world.edit((d) => {
      const display = d.install({ id: Symbol(), initial: 0 });
      d.derive(
        display,
        (y: number) => {
          if (refuse) {
            rejected = y;
            throw Error("discard");
          }
          return y;
        },
        [0],
        [current(poses, (frame) => frame.get(body)!.y)],
        (y) => y,
      );
    }),
  );
  const before = panel.read();
  const attempted = panel.advance(540);
  draw(panel.read());
  if (
    attempted.accepted ||
    attempted.completed ||
    paints.length !== 2 ||
    paints[1]?.revision !== before.revision ||
    paints[1]?.box !== before.box ||
    rejected === undefined
  )
    throw Error("refused pose displayed");
  refuse = false;
  result(
    world.edit((d) =>
      d.submit(
        installed.solver,
        "lift",
        strike(before.box.id, 0, before.box.y, 16),
        copyStrike,
      ),
    ),
  );
  result(panel.advance(540));
  if (
    listener.failure ||
    Number(paints.length) !== 3 ||
    paints.some((p) => p.box.y === rejected) ||
    paints.at(-1)!.box.y <= before.box.y
  )
    throw Error("stale retry");
  if (display) {
    if (
      painted.length !== 3 ||
      painted[0] !== painted[1] ||
      painted[1] === painted[2]
    )
      throw Error("painted a refused frame");
    result(panel.advance(600));
    if (listener.failure) throw Error("rotated mark");
    display.dispose();
    container?.remove();
  }
  panel.dispose();
}

{
  const panel = stage(installation(R), 0);
  const data = flight();
  panel.observe(data.record);
  const pending = new Set<() => void>();
  const pictures: Picture[] = [];
  const display = repaint(
    panel.observe,
    (picture) => pictures.push(picture),
    (paint) => {
      pending.add(paint);
      return () => {
        pending.delete(paint);
      };
    },
  );
  result(panel.advance(1140));
  display.resize();
  if (
    pictures.length ||
    pending.size !== 1 ||
    panel.time.wake ||
    data.response !== 56
  )
    throw Error("late host");
  for (const paint of pending) {
    pending.delete(paint);
    paint();
  }
  if (pictures.at(-1)?.tick !== 114 || Number(pictures.length) !== 1)
    throw Error("missing sleep picture");
  result(panel.strike(1990));
  result(panel.advance(2000));
  if (!pending.size) throw Error("missing repaint request");
  display.dispose();
  if (pending.size || !panel.read().box.spin)
    throw Error("detach changed motion");
  panel.dispose();
}

// A fractional host callback before sleep cannot move the later strike
// into the last quiet interval.
for (const callbacks of [[1140], [10, 20.4, 1140]]) {
  const panel = stage(installation(R), 0);
  const log = flight();
  panel.observe(log.record);
  for (const t of callbacks) result(panel.advance(t));
  const held = panel.read();
  result(panel.strike(1990));
  if (
    panel.time.tick.value !== 199 ||
    panel.time.remainder.decimal !== "0" ||
    panel.time.wake?.delay.value !== 10
  )
    throw Error("host subtraction moved strike");
  result(panel.advance(1991));
  if (panel.read().box !== held.box) throw Error("early step");
  result(panel.advance(3460));
  if (log.response !== 281 || !panel.read().box.sleeping)
    throw Error("shifted response");
  panel.dispose();
}
