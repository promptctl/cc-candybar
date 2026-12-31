import {
  accepted,
  current,
  directionalSource,
  mountedSource,
  whole,
} from "@promptctl/candymotion";
import { counted, nativeCost } from "./rapier-counters.js";
import { setup, rectangle, R, copy, impulse } from "./rapier-load.js";
import { centre } from "./rapier-star.js";
import { result } from "./result.js";
import { poseAt, samePose } from "./source-field.js";
import {
  printReading,
  projectPrint,
  sameView,
  type ProofView,
  type Spectrum,
  type PrintProjection,
} from "./ink-exposure.js";

function check(ok: unknown, reason: string) {
  if (!ok) throw Error(reason);
}

const rows = [
  { red: 2, green: 1, blue: 0 },
  { red: 2, green: 3, blue: 0 },
];
function* packed() {
  const values = new Float64Array([2, 3, 0, 2, 1, 0]);
  const row = {
    red: 0,
    green: 0,
    blue: 0,
    get paint() {
      throw Error("unselected");
    },
  };
  for (let i = 0; i < values.length; i += 3) {
    row.red = values[i]!;
    row.green = values[i + 1]!;
    row.blue = values[i + 2]!;
    yield row;
  }
  values.fill(0);
  row.red = 0;
}

type Drawing = PrintProjection & {
  readonly revision: number;
  readonly tick: number;
};
function trial(views: boolean, spectra: () => Iterable<Spectrum>) {
  const cost = nativeCost();
  const { w, state, id, port, pose } = setup(
    [{ ...rectangle, x: 0, y: 0 }],
    250,
    { ...R, ...counted(R, () => cost) },
  );
  const spot = directionalSource(
    { frame: { local: id }, x: 0.25, y: 0 },
    [1, 0],
  );
  let samples = 0;
  const measure = (p: ReturnType<typeof poseAt>) => {
    if (!p) throw Error("lost print");
    samples++;
    return printReading(mountedSource(p, spot), spectra());
  };
  const meter = result(
    w.install({ id: Symbol(), initial: measure(pose()) }, (v) => v),
  );
  result(
    w.edit((d) => {
      d.derive(
        whole(meter, Object.is),
        measure,
        [0],
        [current(state, (f) => poseAt(f.get(id)), samePose)],
        (p) => p,
      );
    }),
  );
  result(w.time.advance(20));
  check(pose().sleeping && !w.time.wake, "stock did not settle");
  const initial = result(w.read(meter));
  const start = cost.steps,
    count = samples;
  const neutral: ProofView = { stops: 0, pan: 0, scale: 1, clipRight: 80 };
  const left: Drawing[] = [],
    right: Drawing[] = [];
  function camera(draws: Drawing[]) {
    const eye = Symbol();
    const setting = result(
      w.install(
        { id: eye, initial: neutral },
        ({ pan, scale, clipRight, stops }) =>
          Object.freeze({ pan, scale, clipRight, stops }),
      ),
    );
    return {
      set: (v: ProofView) => result(w.set(setting, v)),
      attach: () =>
        result(
          w.watch(
            [
              accepted(meter, (v) => v, Object.is),
              accepted(setting, (v) => v, sameView),
            ],
            (light, view) => projectPrint(eye, light, view),
            ({ result: reading, revision, tick }) => {
              draws.push({ ...reading, revision, tick: tick.value });
            },
          ),
        ),
    };
  }
  function compare() {
    const a = camera(left),
      b = camera(right);
    const first = a.attach(),
      other = b.attach();
    const dim = { ...neutral, stops: -1 };
    a.set(dim);
    a.set({ ...dim });
    check(left.length === 2, "equal gain invalidated the view");
    a.set({ ...dim, clipRight: 20 });
    a.set(dim);
    a.set({ ...dim, pan: 0.25 });
    a.set({ ...dim, pan: 0.25, scale: 1.25 });
    a.set({ ...dim, pan: 4 });
    a.set({ ...dim, pan: 0.25, scale: 1.2 });
    a.set({ ...dim, pan: 0.25, scale: 2 });
    check(
      left.length === 9 &&
        right.length === 1 &&
        !first.failure &&
        !other.failure &&
        left[3]!.origin?.x === 44 &&
        left[4]!.origin?.x === 40 &&
        left[5]!.origin?.x === 50 &&
        left[6]!.origin === null &&
        left[7]!.origin?.x === 48 &&
        left[7]!.origin.y === 38.5 &&
        left[7]!.height === 77 &&
        left[8]!.origin?.x === 80,
      "independent crop, pan and backing scale",
    );
    first.unsubscribe();
    return () => {
      check(
        left.length === 9 && right.length === 2 && !other.failure,
        "detached draw",
      );
      const reattached = a.attach(),
        last = left.at(-1)!;
      check(
        !reattached.failure &&
          left.length === 10 &&
          last.revision === w.revision &&
          last.tick === w.time.tick.value &&
          last.revision === right[1]!.revision &&
          last.origin &&
          right[1]!.origin &&
          Math.abs(last.origin.x - 88) < 1e-4 &&
          Math.abs(right[1]!.origin.x - 48) < 1e-4,
        "reattachment",
      );
      reattached.unsubscribe();
      other.unsubscribe();
    };
  }
  const reattach = views ? compare() : undefined;
  result(w.time.advance(360_000));
  check(
    samples === count &&
      cost.steps === start &&
      result(w.read(meter)) === initial &&
      !w.time.wake,
    "a view woke the stock",
  );
  result(
    w.edit((d) =>
      d.submit(port, "move print", impulse(id, centre(id), 2), copy),
    ),
  );
  result(w.time.advance(1));
  const moved = result(w.read(meter));
  check(
    cost.steps === start + 1 &&
      samples === count + 1 &&
      Math.abs(moved.mark.at.x - 0.5) < 1e-6 &&
      moved.mark.forward[0] === 1,
    "mark did not follow the material",
  );
  reattach?.();
  const history = [initial, moved].map(({ scene, mark }) => {
    check(scene.r === 2 && scene.g === 1 && scene.b === 0, "linear meter");
    return [mark.at.x, mark.at.y, scene.r, scene.g, scene.b];
  });
  result(w.dispose());
  return { history, steps: cost.steps, left, right };
}

export function proofSheet() {
  const record = trial(true, () => rows);
  const headless = trial(false, packed);
  check(
    record.steps === headless.steps &&
      JSON.stringify(record.history) === JSON.stringify(headless.history),
    "meter depends on a display",
  );
  return record;
}
