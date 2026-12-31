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
  const camera = () =>
    result(
      w.install(
        { id: Symbol(), initial: neutral },
        ({ pan, scale, clipRight, stops }) =>
          Object.freeze({ pan, scale, clipRight, stops }),
      ),
    );
  const a = camera(),
    b = camera();
  const watch = (setting: typeof a, draws: Drawing[]) => {
    const eye = Symbol();
    return result(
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
    );
  };
  const left: Drawing[] = [],
    right: Drawing[] = [];
  const one = views ? watch(a, left) : undefined,
    two = views ? watch(b, right) : undefined;
  if (views) {
    const dim = { ...neutral, stops: -1 };
    result(w.set(a, dim));
    result(w.set(a, { ...dim }));
    result(w.set(a, { ...dim, clipRight: 30 }));
    result(w.set(a, { ...dim, pan: 0.25, scale: 2 }));
    check(
      left.length === 4 && right.length === 1 && !one?.failure && !two?.failure,
      "wrong redraws",
    );
    one?.unsubscribe();
  }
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
  const back = views ? watch(a, left) : undefined;
  if (views) {
    check(
      !back?.failure &&
        left.length === 5 &&
        right.length === 2 &&
        left[4]!.revision === w.revision &&
        left[4]!.tick === w.time.tick.value &&
        Math.abs(left[4]!.x - 88) < 1e-4 &&
        Math.abs(right[1]!.x - 48) < 1e-4,
      "reattachment",
    );
    back?.unsubscribe();
    two?.unsubscribe();
  }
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
