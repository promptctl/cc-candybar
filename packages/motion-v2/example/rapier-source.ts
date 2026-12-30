import {
  accepted,
  current,
  directionalSource,
  mountedSource,
  sampleField,
  type Tick,
  whole,
} from "@promptctl/candymotion";
import { type Body } from "@promptctl/candymotion/rapier";
import { ms } from "./drive.js";
import { setup } from "./rapier-load.js";
import { result } from "./result.js";
import {
  fan,
  point,
  poseAt,
  samePose,
  tick,
  type SourcePlacement,
  type SourceReading,
} from "./source-field.js";

interface Readings {
  readonly start: SourceReading | undefined;
  readonly end: SourceReading | undefined;
}

function turn(reviewFailure: boolean, reversed: boolean, x: number, y: number) {
  const arm: Body = {
    id: Symbol("turning arm"),
    x: x + 0.5,
    y,
    motion: { kind: "dynamic", density: 1, vy: 4, spin: 8 },
    shape: { kind: "box", halfWidth: 0.5, halfHeight: 0.12 },
  };
  const pivot: Body = {
    id: Symbol("pivot"),
    x,
    y,
    motion: { kind: "fixed" },
    shape: { kind: "box", halfWidth: 0.1, halfHeight: 0.1 },
  };
  const { w, state, read } = setup(reversed ? [pivot, arm] : [arm, pivot], 100);
  const a = read().member(arm.id)!;
  const b = read().member(pivot.id)!;
  const key = Symbol("pin");
  result(
    w.set(state, {
      kind: "pin",
      key,
      contacts: false,
      a: { frame: { local: a }, x: -0.5, y: 0 },
      b: { frame: { local: b }, x: 0, y: 0 },
    }),
  );
  const pin = read().connection(key)!;
  const attachment = directionalSource(
    { frame: { local: a }, x: 0.5, y: 0 },
    [1, 0],
  );
  const probe = point(x + 1, y + 1);
  const selected = (pose: SourcePlacement | undefined, when: Tick) =>
    pose && sampleField(fan(mountedSource(pose, attachment)), probe, when);
  const sampled = result(
    w.install<Readings | undefined>(
      {
        id: Symbol("probe readings"),
        initial: undefined,
      },
      (value) => value,
    ),
  );
  const startPose = accepted(state, (frame) => poseAt(frame.get(a)), samePose);
  const endPose = current(state, (frame) => poseAt(frame.get(a)), samePose);
  result(
    w.edit((d) => {
      d.evolve(
        [whole(sampled, Object.is)],
        {
          initial: 0,
          evolve(
            prior,
            [start, end]: readonly [
              SourcePlacement | undefined,
              SourcePlacement | undefined,
            ],
            interval,
          ) {
            return {
              next: prior,
              output: [
                Object.freeze({
                  start: selected(start, interval.start),
                  end: selected(end, interval.end),
                }),
              ],
              needs: [],
            };
          },
        },
        ["start", "end"],
        reversed
          ? { end: endPose, start: startPose }
          : { start: startPose, end: endPose },
        (start, end) => [start, end] as const,
      );
    }),
  );
  const acceptedReadings: Readings[] = [];
  const observation = result(
    w.watch(
      [accepted(sampled, (value) => value, Object.is)],
      (value) => value,
      (sample) => {
        if (sample.result) acceptedReadings.push(sample.result);
      },
    ),
  );

  if (reviewFailure) {
    let proposed: Readings | undefined;
    const guard = result(
      w.connect(
        [
          {
            role: "probe",
            accepts(reading: Readings | undefined) {
              proposed = reading;
              return reading === undefined;
            },
          },
        ] as const,
        { probe: sampled },
      ),
    );
    const old = read(),
      revision = w.revision;
    const failed = w.time.elapse(ms(125));
    if (
      failed.accepted ||
      !proposed?.end?.inside ||
      read() !== old ||
      w.revision !== revision ||
      w.time.tick.value !== 0 ||
      w.time.backlog !== 1 ||
      w.time.remainder.decimal !== "25" ||
      acceptedReadings.length ||
      result(w.read(sampled)) !== undefined
    )
      throw Error("refused reading changed accepted state");
    result(w.withdraw(guard));
  }
  result(w.time.elapse(ms(reviewFailure ? 0 : 125)));
  if (
    acceptedReadings.length !== 1 ||
    acceptedReadings[0] !== result(w.read(sampled)) ||
    w.time.tick.value !== 1 ||
    w.time.backlog !== 0 ||
    w.time.remainder.decimal !== "25"
  )
    throw Error("expected one accepted sample at the solved boundary");

  const { start, end } = acceptedReadings[0]!;
  const after = selected(poseAt(read().get(a)), tick(1));
  if (
    !start ||
    !end ||
    start.tick !== 0 ||
    end.tick !== 1 ||
    start.inside ||
    !end.inside ||
    JSON.stringify(after) !== JSON.stringify(end)
  )
    throw Error("source used the wrong physical instant");
  const mixed = (p: SourceReading, heading: SourceReading) =>
    sampleField(
      fan(directionalSource(point(p.x, p.y), [heading.u, heading.v])),
      probe,
      tick(1),
    ).inside;
  if (mixed(start, end) || mixed(end, start))
    throw Error("probe cannot distinguish mixed instants");

  result(
    w.set(state, { kind: "release and remove", connection: pin.id, id: a }),
  );
  result(w.set(state, { kind: "add", body: arm }));
  if (read().member(arm.id) === a) throw Error("replacement kept an old life");
  result(w.time.elapse(ms(75)));
  const departed = result(w.read(sampled));
  if (departed?.start || departed?.end || observation.failure)
    throw Error("source took its replacement's pose");
  result(w.dispose());
  if (!end.inside) throw Error("retained sample changed on retirement");

  return [start.x - x, start.y - y, end.x - x, end.y - y, end.u, end.v];
}

for (const reversed of [false, true]) {
  for (const [x, y] of [
    [2, 1],
    [9, -3],
  ] as const) {
    const clean = turn(false, reversed, x, y);
    const retry = turn(true, reversed, x, y);
    if (clean.some((value, i) => value !== retry[i]))
      throw Error("refused and retried source diverged from clean run");
    if (Math.abs(clean[2]! - 0.714) > 0.03 || Math.abs(clean[3]! - 0.7) > 0.03)
      throw Error("expected the connected arm to turn around the real pivot");
  }
}
