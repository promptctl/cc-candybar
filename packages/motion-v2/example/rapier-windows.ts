import {
  drop,
  impacts,
  outline,
  platform,
  mark,
  type PartPicture,
} from "./rapier-part.js";
import { presenter, repaint } from "./rapier-view.js";
import { nativeCost, counted } from "./rapier-counters.js";
import { R } from "./rapier-load.js";
import { result } from "./result.js";

function run(mode: "headless" | "one" | "two" | "irregular") {
  const cost = nativeCost();
  const scene = drop({ ...R, ...counted(R, () => cost) }, 0);
  const log = impacts();
  const trail: PartPicture[] = [];
  const recorder = scene.observe((p) => {
    trail.push(p);
    log.record(p);
  });
  let ms = 0;
  const pending = new Set<() => void>();
  let draws = 0;
  function attach(scale: number) {
    const pane = globalThis.document?.createElement("div");
    if (pane) {
      pane.style.cssText =
        "position:absolute;right:110%;width:" +
        scale * 10 +
        "px;height:" +
        scale * 10 +
        "px";
      pane.ownerDocument.body.append(pane);
    }
    const display = pane && presenter(pane, [outline, platform.shape]);
    const lights: number[] = [];
    let last: PartPicture | undefined;
    const paint = repaint<PartPicture>(
      (shot, light) => {
        draws++;
        display?.draw(shot, light);
        const canvas = pane?.querySelector("canvas");
        if (
          shot.box !== scene.read().box ||
          (shot !== last && shot.tick < (last?.tick ?? 0))
        )
          throw Error("stale pose");
        if (shot.box) {
          const { x, y, angle } = shot.box;
          const position = [
            x + mark.x * Math.cos(angle) - mark.y * Math.sin(angle),
            y + mark.x * Math.sin(angle) + mark.y * Math.cos(angle),
          ] as const;
          if (position.some((n) => !Number.isFinite(n * scale)))
            throw Error("invalid drawing");
          if (canvas) {
            const [u, v] = position;
            const pixel = canvas
              .getContext("2d")!
              .getImageData(
                (0.5 + u / 10) * canvas.width,
                (0.81 - v / 10) * canvas.height,
                1,
                1,
              ).data;
            if (
              pixel.join() !== "34,34,28,255" ||
              canvas.dataset.tick !== String(shot.tick) ||
              canvas.dataset.revision !== String(shot.revision)
            )
              throw Error("mark misplaced");
          }
        }
        lights.push(light);
        last = shot;
      },
      (action) => {
        pending.add(action);
        return () => pending.delete(action);
      },
      () => ms,
    );
    const view = scene.observe(paint.show);
    return {
      paint,
      lights,
      get latest() {
        return last;
      },
      detach() {
        view.unsubscribe();
        paint.dispose();
        display?.dispose();
        pane?.remove();
        if (view.failure) throw Error("observation failed");
      },
    };
  }
  function flush(now: number) {
    ms = now;
    const batch = [...pending];
    pending.clear();
    for (const draw of batch) draw();
  }
  let first = mode === "headless" ? undefined : attach(40);
  const second = mode === "two" ? attach(96) : undefined;
  flush(0);
  result(scene.advance(400));
  if (mode === "irregular") {
    first?.detach();
    first = undefined;
    if (pending.size) throw Error("queued after detach");
  } else flush(400);
  result(scene.advance(800));
  if (log.response !== 75) throw Error("missed impact");
  if (mode === "irregular") {
    if (draws !== 1 || pending.size) throw Error("painted detached");
    first = attach(96);
  }
  flush(815);
  if (
    first &&
    (first.latest?.tick !== 80 || first.latest.box !== scene.read().box)
  )
    throw Error("missed current pose");
  if (
    mode === "irregular" &&
    (draws !== 2 || pending.size || first?.lights[0] !== 0)
  )
    throw Error("replayed");
  result(scene.advance(1510));
  if (scene.time.wake || cost.steps !== 151 || !scene.read().box?.sleeping)
    throw Error("expected sleep");
  flush(1510);
  if (first) {
    const before = second?.lights.length;
    first.paint.highlight();
    flush(1510);
    flush(1610);
    flush(1710);
    if (
      first.lights.slice(-3).join() !== "1,0.5,0" ||
      pending.size ||
      second?.lights.length !== before
    )
      throw Error("fade");
    first.paint.highlight();
    flush(1710);
    first.paint.cancelHighlight();
    flush(1720);
    if (
      pending.size ||
      first.lights.at(-1) !== 0 ||
      scene.time.wake ||
      cost.steps !== 151 ||
      !scene.read().box?.sleeping
    )
      throw Error("glow woke solver");
  }
  scene.strike(2510);
  result(scene.advance(2520));
  flush(2520);
  if (first) {
    first.paint.highlight();
    flush(2530);
    first.paint.cancelHighlight();
    flush(2540);
    if (pending.size || !scene.time.wake || scene.read().box?.sleeping)
      throw Error("lost flight");
  }
  scene.speed(2820, 0.5);
  if (mode !== "irregular") flush(2820);
  result(scene.advance(11000));
  flush(11000);
  const end = scene.read();
  if (
    !end.box?.sleeping ||
    scene.time.wake ||
    Number(log.response) !== 323 ||
    recorder.failure ||
    pending.size ||
    Number(cost.steps) !== 556 ||
    trail.at(-1)?.tick !== 656
  )
    throw Error("lost outcome");
  for (const view of [first, second])
    if (view) {
      if (view.latest?.box !== end.box || view.latest?.tick !== 656)
        throw Error("stale last picture");
      view.detach();
    }
  const count = trail.reduce((sum, p) => sum + p.contacts.length, 0);
  const evidence = JSON.stringify([
    trail.map((p) => [p.revision, p.tick, p.box, p.support, p.contacts]),
    cost.steps,
  ]);
  scene.dispose();
  console.log({ mode, samples: trail.length, count, steps: cost.steps, draws });
  return evidence;
}
const silent = run("headless");
for (const mode of ["one", "two", "irregular"] as const)
  if (run(mode) !== silent) throw Error("presentation changed accepted motion");
