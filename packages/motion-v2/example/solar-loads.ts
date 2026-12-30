import { result as ok } from "./result.js";
import {
  createTimedWorld,
  type Identity,
  type Tick,
} from "@promptctl/candymotion";
import {
  copyLoad,
  horizontal,
  inWind,
  mechanics,
  type Load,
  type Wind,
} from "./solar-mechanics.js";
import {
  absorb,
  deliver,
  exposure,
  light,
  reacting,
} from "./solar-pressure.js";
import { front, plate, population, select } from "./solar-surfaces.js";
import { illuminate, sunlight, type Beam } from "./sunshine.js";

function check(ok: boolean, what: string) {
  if (!ok) throw new Error(what);
}
function checkLoad(load: Load, x: number, y: number, force: number) {
  check(
    load.at.frame === "world" && load.at.x === x && load.at.y === y,
    "application point",
  );
  check(
    load.x.unit === "N" &&
      load.x.value === force &&
      load.y.unit === "N" &&
      load.y.value === 0,
    "force",
  );
}

const step = { unit: "simulation ms", value: 100 } as const;
const face = plate.read(front);
function painted<T extends object>(reading: T) {
  return {
    ...reading,
    get paint(): never {
      throw Error("unrelated paint");
    },
  };
}
const sheet = {
  at: painted(face.at),
  projectedArea: painted(face.projectedArea),
};
const flakes = population(2);
flakes.append([7, 8, 10, -1]);
const b = select(flakes.append([3, -1, 0.5, -1]));

function trial(
  {
    time = 0,
    screened = false,
    wind = 4,
    authored,
  }: {
    time?: number;
    screened?: boolean;
    wind?: number;
    authored?: number;
  },
  [plateN, flakeN]: [number, number],
  [plateImpulse, flakeImpulse]: [number, number],
) {
  const w = createTimedWorld(Symbol(), step);
  ok(w.time.advance(time));
  const sampled: number[] = [];
  const beam: Beam = {
    sample(at, t) {
      sampled.push(t.value);
      return screened ? { unit: "W/m²", value: 0 } : sunlight.sample(at, t);
    },
  };
  const air: Wind = {
    sample: (at) => ({ unit: "m/s", value: at.x === 1 ? 4 : wind }),
  };
  const flake = flakes.surface.read(b);
  const slow = mechanics(0);
  const fast = mechanics(6);
  const [platePort, flakePort, a, f, p, q, onPlate, onFlake] = ok(
    w.edit((d) => {
      const first = inWind(d, sheet.at, air, slow);
      const second = inWind(d, flake.at, air, fast);
      const left = exposure(d, sheet, beam, w.time.tick);
      const right = exposure(d, flake, beam, w.time.tick);
      d.contribute(
        first.port,
        light,
        deliver,
        [0],
        [left.force],
        (v) => v,
        copyLoad,
      );
      d.contribute(
        second.port,
        light,
        deliver,
        [0],
        [right.force],
        (v) => v,
        copyLoad,
      );
      if (authored !== undefined)
        d.submit(
          first.port,
          "authored",
          horizontal(sheet.at, authored),
          copyLoad,
        );
      return [
        first.port,
        second.port,
        first.impulse,
        second.impulse,
        left.load,
        right.load,
        left.law,
        right.law,
      ] as const;
    }),
  );
  const before = w.revision;
  const invalid = w.withdraw(platePort);
  check(
    !invalid.accepted &&
      invalid.cause === "inactive endpoint" &&
      invalid.role === "receiver" &&
      w.revision === before &&
      w.time.tick.value === time &&
      sampled.length === 0,
    "lost receiver before advancement",
  );
  if (false) {
    // @ts-expect-error An impulse reading is not a receiving endpoint.
    w.edit((d) => d.submit(a, "light", horizontal(sheet.at, 3), copyLoad));
    w.edit((d) =>
      d.submit(
        platePort,
        "kick",
        // @ts-expect-error A receiver for forces cannot integrate an impulse a second time.
        { ...horizontal(sheet.at, 1), x: { unit: "N s", value: 1 } },
        copyLoad,
      ),
    );
  }
  const evaluated: Identity<symbol>[] = [];
  ok(w.trace([], (record) => evaluated.push(...record.evaluated)));
  const result = w.time.advance(1);
  ok(result);
  check(evaluated.length === 8, "two laws, four senders and two receivers");
  for (const owner of [onPlate, onFlake, platePort, flakePort]) {
    check(
      evaluated.filter((item) => item === owner).length === 1,
      "one evaluation",
    );
  }
  check(
    sampled.length === 2 && sampled.every((t) => t === time),
    "declared instant",
  );
  checkLoad(ok(w.read(p)), 1, 2, plateN);
  checkLoad(ok(w.read(q)), 3, -1, flakeN);
  check(
    ok(w.read(a)) === plateImpulse && ok(w.read(f)) === flakeImpulse,
    "once-integrated impulse",
  );

  function delivered(
    body: ReturnType<typeof mechanics>,
    port: Identity<symbol>,
    x: number,
    y: number,
    forces: number[],
  ) {
    const [loads] = body.batches;
    if (body.batches.length !== 1 || !loads || loads.length !== forces.length)
      throw new Error("one receiver batch");
    const sorted = [...loads].sort((l, r) => l.x.value - r.x.value);
    forces
      .sort((l, r) => l - r)
      .forEach((force, i) => checkLoad(sorted[i]!, x, y, force));
    const records = result.transfers.filter(
      (r) => r.kind === "contribution" && r.to === port,
    );
    check(
      records.length === forces.length &&
        records.every(
          (r) =>
            r.kind === "contribution" &&
            r.from === undefined &&
            r.origin.kind ===
              (r.source === "authored" ? "submission" : "computed"),
        ),
      "origin",
    );
  }
  delivered(slow, platePort, 1, 2, [
    4,
    ...(plateN ? [plateN] : []),
    ...(authored === undefined ? [] : [authored]),
  ]);
  delivered(fast, flakePort, 3, -1, [wind - 6, ...(flakeN ? [flakeN] : [])]);
  ok(w.dispose());
}

// Each pair is plate, flake. Check pressure in N and the total impulse in N s.
trial({}, [8, 0.5], [1.2, -0.15]);
trial({ time: 1 }, [10, 1], [1.4, -0.1]);
trial({ screened: true }, [0, 0], [0.4, -0.2]);
trial({ screened: true, authored: 8 }, [0, 0], [1.2, -0.2]);
trial({ authored: 3 }, [8, 0.5], [1.5, -0.15]);
flakes.update(b, [3, -1, 1, -1]);
trial({}, [8, 1], [1.2, -0.1]);
flakes.update(b, [3, -1, 1, 1]);
trial({ wind: 8 }, [8, 0], [1.2, 0.2]);
flakes.dispose();

const t: Tick = { unit: "simulation tick", value: 0 };
const direct = absorb(illuminate(sheet, sunlight, t));
checkLoad(direct, 1, 2, 8);
checkLoad(
  copyLoad({ at: direct.at, x: painted(direct.x), y: painted(direct.y) }),
  1,
  2,
  8,
);
if (false) {
  const at = sheet.at;
  const intensity = sunlight.sample(at, t);
  // @ts-expect-error Position without projected area is insufficient.
  absorb({ at, intensity });
  // @ts-expect-error An application point has a physical frame.
  absorb({ ...sheet, intensity, at: { ...at, frame: "screen" } });
  // @ts-expect-error Total power cannot supply incident intensity.
  absorb({ ...sheet, intensity: { unit: "W", value: 123 } });
}

function recoil() {
  const w = createTimedWorld(Symbol(), step);
  const lamp = mechanics(0);
  const target = mechanics(0);
  const [from, to, a, b] = ok(
    w.edit((d) => {
      function end(body: typeof lamp) {
        const speed = d.install({ id: Symbol("m/s"), initial: 0 });
        const impulse = d.install({ id: Symbol("N s"), initial: 0 });
        const port = d.receive(
          [speed, impulse],
          reacting(body.receiver),
          body.motion,
        );
        return { impulse, port };
      }
      const emitter = end(lamp);
      const absorber = end(target);
      const beam = exposure(d, sheet, sunlight, t);
      d.transfer(
        { from: emitter.port, to: absorber.port },
        light,
        deliver,
        [0],
        [beam.force],
        (v) => v,
        copyLoad,
      );
      return [
        emitter.port,
        absorber.port,
        emitter.impulse,
        absorber.impulse,
      ] as const;
    }),
  );
  const result = w.time.advance(1);
  ok(result);
  const [exchange] = result.transfers;
  check(
    result.transfers.length === 1 &&
      exchange?.kind === "contribution" &&
      exchange.from === from &&
      exchange.to === to &&
      exchange.source === "radiation",
    "one internal exchange",
  );
  check(ok(w.read(a)) === -0.8 && ok(w.read(b)) === 0.8, "equal and opposite");
  for (const body of [lamp, target]) {
    check(
      body.batches.length === 1 && body.batches[0]?.length === 1,
      "one delivery per end",
    );
  }
  checkLoad(lamp.batches[0]![0]!, 1, 2, -8);
  checkLoad(target.batches[0]![0]!, 1, 2, 8);
  ok(w.dispose());
}
recoil();

const measured = createTimedWorld(Symbol(), step);
let readings = 0;
const instrumented: Beam = {
  sample(position, time) {
    readings++;
    return sunlight.sample(position, time);
  },
};
const invalid = measured.edit((d) => {
  exposure(d, sheet, instrumented, {
    // @ts-expect-error A host timestamp cannot supply an exposure tick.
    unit: "host ms",
    get value(): never {
      throw Error("read the value of a host timestamp");
    },
  });
});
check(
  !invalid.accepted &&
    "error" in invalid &&
    invalid.error instanceof RangeError &&
    readings === 0 &&
    !measured.time.wake,
  "invalid exposure time",
);
ok(measured.dispose());
