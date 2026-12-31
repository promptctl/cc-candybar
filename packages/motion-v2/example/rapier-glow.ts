import {
  accepted,
  colourTransform,
  createTimedWorld,
  current,
  grains,
  linearRGB,
  whole,
  type LinearRGB,
} from "@promptctl/candymotion";
import { assembly } from "@promptctl/candymotion/rapier";
import { result } from "./result.js";
import { R } from "./rapier-load.js";
import { counted, nativeCost } from "./rapier-counters.js";
import { ms, step } from "./drive.js";
import {
  point,
  poseAt,
  samePose,
  type SourcePlacement,
} from "./source-field.js";
import { floor, impact, shoe, type Hit } from "./rapier-striker.js";
import { coupon, glow } from "./tip-light.js";
import { closeTo } from "./light-probe.js";

type Reading = ReturnType<typeof coupon>;

// The strike cuts power to the moving bulb. A stationary sign has the same
// initial colour, and stays lit regardless of what the bulb does.
function trial(visible: boolean, refuse: boolean) {
  const box = shoe(0, 0);
  const cost = nativeCost();
  const w = createTimedWorld(Symbol(), step);
  const [state] = result(
    w.edit((d) =>
      assembly(
        d,
        { ...R, ...counted(R, () => cost) },
        {
          gravity: { x: 0, y: -10 },
          bodies: [box, floor],
        },
      ),
    ),
  );
  const frame = () => result(w.read(state));
  const id = frame().member(box.id)!;
  const support = frame().member(floor.id)!;
  const dust = result(w.admit(grains(Symbol("dust"))));
  const paint = result(
    w.install<LinearRGB>(
      { id: Symbol("sign"), initial: linearRGB(1, 0.5, 0.25) },
      colourTransform("srgb-linear").convert,
    ),
  );
  let calls = 0;
  const [meter] = result(
    w.edit((d) => {
      const spot = d.install<Reading>(
        { id: Symbol("card"), initial: undefined },
        (value) => value,
      );
      d.evolve(
        [whole(spot, Object.is)],
        {
          initial: true,
          evolve(
            on,
            [pose, hit]: readonly [
              SourcePlacement | undefined,
              Hit | undefined,
            ],
            interval,
          ) {
            const live = on && hit?.interval.end.value !== interval.end.value;
            calls++;
            const lamp = pose && {
              id,
              at: point(pose.x, pose.y),
              intensity: { unit: "W/sr" as const, value: live ? 8 : 0 },
            };
            const sample = coupon(lamp, point(-1, 0.5), [1, 0], interval.end);
            return { next: live, output: [sample], needs: [] };
          },
        },
        ["placement", "hit"],
        {
          placement: current(state, (f) => poseAt(f.get(id)), samePose),
          hit: current(
            state,
            (f) => impact(f.contacts, id, support, 1),
            Object.is,
          ),
        },
        (p, h) => [p, h] as const,
      );
      return [spot] as const;
    }),
  );
  const read = () => result(w.read(meter));
  let sign: ReturnType<typeof glow> | undefined;
  let profiles = 0;
  let bulbY: number | undefined;
  const view = visible
    ? [
        result(
          w.watch(
            [accepted(paint, (v) => v, Object.is)],
            (ink) => ink,
            ({ result: ink }) => {
              profiles++;
              sign = glow(ink, 4);
            },
          ),
        ),
        result(
          w.watch(
            [accepted(state, (f) => f.get(id)?.y)],
            (y) => y,
            ({ result: y }) => {
              bulbY = y;
            },
          ),
        ),
      ]
    : undefined;
  const draw = (top: number, offset: number) => ({
    bulb: bulbY !== undefined && bulbY <= top,
    sign: sign?.(offset),
  });
  result(w.time.advance(1));
  const active = read();
  if (active?.source !== id || active.when.value !== 1)
    throw Error("missing light");
  closeTo(active.reflected.value, 0.32);
  if (view) {
    const before = calls;
    if (
      !draw(0.52, 0).bulb ||
      draw(0.25, 0).bulb ||
      draw(0.25, 0).sign?.r !== 1 ||
      !draw(0.25, 2).sign?.r ||
      draw(0.25, 5).sign?.r !== 0 ||
      read() !== active ||
      calls !== before
    )
      throw Error("cropping or bloom changed the light");
  }

  if (refuse) {
    const veto = result(
      w.connect(
        [
          { role: "lit", accepts: (v: Reading) => v?.reflected.value !== 0 },
        ] as const,
        { lit: meter },
      ),
    );
    const denied = w.time.elapse(ms(10));
    if (
      denied.accepted ||
      !w.time.backlog ||
      denied.transfers.length ||
      read() !== active ||
      frame().contacts.length
    )
      throw Error("a rejected strike turned the lamp off");
    result(w.withdraw(veto));
  }
  const hit = w.time.elapse(ms(refuse ? 0 : 10));
  result(hit);
  const off = read();
  const cause = impact(frame().contacts, id, support, 1);
  if (
    !cause ||
    !hit.transfers.some((t) => t.kind === "solved" && t.amount === cause) ||
    off?.source !== id ||
    off.when.value !== cause.interval.end.value ||
    off.reflected.value !== 0 ||
    (view && draw(1, 0).sign?.r !== 1)
  )
    throw Error("incorrect strike cutoff");

  result(w.time.advance(198));
  if (w.time.wake || !frame().get(id)?.sleeping)
    throw Error("lamp failed to settle");
  const before = {
    sample: read(),
    calls,
    steps: cost.steps,
    dust: result(w.read(dust)),
    frame: frame(),
  };
  result(w.set(paint, linearRGB(0.25, 0.5, 1)));
  if (view) {
    if (
      view.some((v) => v.failure) ||
      profiles !== 2 ||
      draw(1, 0).sign?.b !== 1 ||
      draw(1, 1).sign?.b === 1
    )
      throw Error("missing display edit");
  }
  if (w.time.wake) throw Error("paint woke physical work");
  const rest = w.time.advance(360000);
  result(rest);
  let particles = 0;
  result(w.read(dust)).visit(() => {
    particles++;
  });
  if (
    w.time.wake ||
    calls !== before.calls ||
    read() !== before.sample ||
    read()?.reflected.value !== 0 ||
    cost.steps !== before.steps ||
    frame() !== before.frame ||
    result(w.read(dust)) !== before.dust ||
    particles ||
    rest.transfers.length ||
    rest.occurrences.length
  )
    throw Error("paint affected the world");
  result(w.dispose());
  return [active.reflected.value, off.reflected.value, off.when.value];
}
const clean = trial(false, false);
for (const retry of [false, true]) {
  const seen = trial(true, retry);
  if (clean.some((v, i) => seen[i] !== v)) throw Error("view changed light");
}
