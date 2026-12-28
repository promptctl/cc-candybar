import {
  accepted,
  current,
  createTimedWorld,
  type Evolution,
  type Receiver,
  type TimedEdit,
} from "@promptctl/candymotion";
import { radiationPressure, type Load } from "./radiation.js";
import { result } from "./result.js";

const at = (y: number) => ({ frame: "world", x: 0, y }) as const;
const load = (force: number, y: number): Load => ({
  at: at(y),
  x: { unit: "N", value: force },
  y: { unit: "N", value: 0 },
});
const copy = (q: Load): Load => ({
  at: { ...q.at },
  x: { ...q.x },
  y: { ...q.y },
});
type Net = { force: number; torque: number; points: string };
type Momentum = readonly [number, number, string];
for (const reverse of [false, true])
  for (const direction of [-1, 1]) {
    const scope = Symbol();
    const w = createTimedWorld(scope, { unit: "simulation ms", value: 100 });
    const scalar = (initial: number) =>
      result(w.install({ id: Symbol(), initial }));
    const linear = scalar(0),
      angular = scalar(0);
    const report = result(w.install({ id: Symbol(), initial: "" }));
    const batches: string[] = [];
    let refuse = false;
    const plate: Receiver<Load, Net> = {
      receive(batch) {
        if (refuse) throw Error("offline");
        const ordered = batch
          .slice()
          .sort((a, b) => direction * (a.at.y - b.at.y));
        const points = ordered.map((q) => q.at.y).join();
        batches.push(points);
        return {
          points,
          force: ordered.reduce((v, q) => v + q.x.value, 0),
          torque: ordered.reduce(
            (v, q) => v + q.at.x * q.y.value - q.at.y * q.x.value,
            0,
          ),
        };
      },
    };
    const integrate: Evolution<
      readonly [number, number],
      Net | undefined,
      Momentum
    > = {
      initial: [0, 0],
      capture: ([p, l]) => [p, l],
      evolve([p, l], total, interval) {
        const seconds = interval.step.value / 1000;
        const next = [
          p + (total?.force ?? 0) * seconds,
          l + (total?.torque ?? 0) * seconds,
        ] as const;
        return { next, output: [...next, total?.points ?? ""], needs: [] };
      },
    };
    const [body] = result(
      w.edit(
        (d) =>
          [d.receive([linear, angular, report], plate, integrate)] as const,
      ),
    );
    const beam = scalar(299792458),
      power = scalar(0);
    const rows = result(
      w.install({ id: Symbol(), initial: [9, 8, 2, -1] }, (v) => v.slice()),
    );
    const inputs = {
      energy: current(power),
      get unused(): never {
        throw Error("read extra capability");
      },
    };
    const jetSource = { source: "jet", decide: () => "repeat" as const };
    const press = (d: TimedEdit<typeof scope>) =>
      d.contribute(
        body,
        { source: "beam", decide: (q) => (q.x.value ? "repeat" : "wait") },
        radiationPressure,
        ["energy"],
        inputs,
        (value) => ({
          surface: { at: at(1), projectedArea: { unit: "m²", value: 2 } },
          intensity: { unit: "W/m²", value },
        }),
        copy,
      );
    const counter = (d: TimedEdit<typeof scope>) =>
      d.contribute(
        body,
        jetSource,
        ([area, y]: readonly [number, number]) => load(-area, y),
        ["area", "height"],
        {
          area: accepted(rows, (v) => v[2] ?? NaN),
          height: accepted(rows, (v) => v[3] ?? NaN),
        },
        (area, y) => [area, y],
        copy,
      );
    const [a, b] = result(
      w.edit((d) => {
        d.submit(body, "tap", load(3, 0), copy);
        const senders = reverse
          ? ([counter(d), press(d)] as const)
          : ([press(d), counter(d)] as const);
        d.derive(
          power,
          (n: number) => n,
          [0],
          [accepted(beam)],
          (n) => n,
        );
        return senders;
      }),
    );
    const cycle = w.edit((d) => {
      d.contribute(
        body,
        jetSource,
        (v: number) => load(v, 1),
        [0],
        [current(linear)],
        (v) => v,
        copy,
      );
    });
    if (
      cycle.accepted ||
      cycle.cause !== "current dependency cycle" ||
      cycle.cycle.length !== 2 ||
      !cycle.cycle.some(
        (edge) => edge.role === "contribution" && edge.owner === body,
      ) ||
      !cycle.cycle.some((edge) => edge.role === 0 && edge.target === body) ||
      w.withdraw(body).accepted
    )
      throw Error("unresolved contribution");
    result(w.calculate());
    if (batches.length) throw Error("early reduction");
    let deliveries = 0;
    function advance(p: number, l: number, ys: number[]) {
      const events = w.time.advance(1);
      result(events);
      const points = (direction === 1 ? ys : ys.slice().reverse()).join();
      if (
        events.transfers.length !== ys.length ||
        batches.length !== ++deliveries ||
        batches.at(-1) !== points ||
        result(w.read(report)) !== points ||
        Math.abs(result(w.read(linear)) - p) > 1e-12 ||
        Math.abs(result(w.read(angular)) - l) > 1e-12
      )
        throw Error("wrong application of load");
    }
    advance(0.3, -0.4, [-1, 0, 1]);
    advance(0.3, -0.8, [-1, 1]);
    result(w.set(beam, 0));
    advance(0.1, -1, [-1]);
    const jet = reverse ? a : b;
    const light = reverse ? b : a;
    result(
      w.edit((d) => {
        d.withdraw(jet);
        d.withdraw(rows);
      }),
    );
    const sleeping = w.revision;
    result(w.time.advance(50));
    if (w.revision !== sleeping || w.withdraw(beam).accepted)
      throw Error("linked but idle");
    result(w.set(beam, 299792458));
    advance(0.3, -1.2, [1]);
    result(w.withdraw(light));
    const [still] = result(
      w.edit(
        (d) =>
          [
            d.contribute(
              body,
              { source: "zero", decide: () => "once" },
              (v: number) => load(v, 0),
              [0],
              [accepted(beam)],
              () => 0,
              copy,
            ),
          ] as const,
      ),
    );
    refuse = true;
    const refused = w.time.advance(1);
    if (refused.accepted || refused.transfers.length || refused.completed)
      throw Error("spent on refusal");
    refuse = false;
    advance(0.3, -1.2, [0]);
    const quiet = w.revision;
    result(w.time.advance(20));
    if (w.revision !== quiet) throw Error("unnecessary interval");
    result(w.withdraw(still));
    result(w.withdraw(body));
    const stale = w.edit((d) => {
      press(d);
    });
    if (stale.accepted || stale.cause !== "inactive endpoint")
      throw Error("delivered without recipient");
    function wrong(d: TimedEdit<typeof scope>) {
      const flat = (n: number) => load(n, 0);
      const screen = (n: number) => ({
        ...load(n, 0),
        at: { frame: "screen", x: 0, y: 0 },
      });
      d.contribute(
        // @ts-expect-error A projected position alone cannot receive load.
        linear,
        jetSource,
        flat,
        [0],
        [accepted(beam)],
        (n) => n,
        copy,
      );
      d.contribute(
        body,
        jetSource,
        // @ts-expect-error A screen point cannot substitute for a physical application point.
        screen,
        [0],
        [accepted(beam)],
        (n) => n,
        copy,
      );
    }
    void wrong;
  }
