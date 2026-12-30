import {
  firstEncounter,
  type Encounter,
  type Step,
  type TranslatingBox,
} from "@promptctl/candymotion";

const parcel = Symbol("parcel");
const gate = Symbol("light curtain");
const spare = Symbol("another gate");
const shape = {
  kind: "box",
  halfWidth: 0.25,
  halfHeight: 0.25,
  get paint(): never {
    throw Error("the curtain should not sample paint");
  },
} as const;
const duration: Step = { unit: "simulation ms", value: 250 };

function reports(
  hit: Encounter<typeof parcel, typeof gate>,
  kind: "entry" | "touch",
) {
  if (
    (hit.kind !== "entry" && hit.kind !== "touch") ||
    hit.kind !== kind ||
    hit.time.value !== 250 ||
    hit.a.frame.local !== parcel ||
    hit.b.frame.local !== gate ||
    hit.a.x !== 0.25 ||
    hit.b.x !== -0.25 ||
    hit.a.y !== -0.25 ||
    hit.b.y !== 0.25
  )
    throw Error(`unexpected curtain reading: ${hit.kind}`);
  return hit;
}

// The provider's packed order is private. Select the same named gate
// after relocating it. The sweep consumes the actual doubles and frames.
function rows(reverse: boolean) {
  const names = reverse ? [gate, spare] : [spare, gate];
  const storage = new Float64Array(reverse ? [0, 0, 10, 10] : [10, 10, 0, 0]);
  return function select<Id extends typeof gate | typeof spare>(
    id: Id,
  ): TranslatingBox<Id> {
    const offset = 2 * names.indexOf(id);
    return {
      id,
      shape,
      at: {
        frame: "world",
        get x() {
          return storage[offset]!;
        },
        get y() {
          return storage[offset + 1]!;
        },
      },
      velocity: { frame: "world", xPerSecond: 0, yPerSecond: 0 },
    };
  };
}

function crossing(y: number, vy: number): TranslatingBox<typeof parcel> {
  return {
    id: parcel,
    shape,
    at: { frame: "world", x: -0.75, y },
    velocity: { frame: "world", xPerSecond: 1, yPerSecond: vy },
  };
}

for (const reverse of [false, true]) {
  const plane = rows(reverse)(gate);
  reports(firstEncounter(crossing(0.25, 1), plane, duration), "touch");
  reports(firstEncounter(crossing(0.75, -1), plane, duration), "entry");
  reports(firstEncounter(crossing(0.5, 0), plane, duration), "touch");
  if (
    firstEncounter(crossing(0.5 + 2 ** -53, 0), plane, duration).kind !== "miss"
  )
    throw Error("the parcel never reaches the other side of the gap");
}

const gateRow = rows(false)(gate);
const retained = reports(
  firstEncounter(crossing(0.75, -1), gateRow, duration),
  "entry",
);
firstEncounter(crossing(0.5 + 2 ** -53, 0), rows(true)(gate), duration);
reports(retained, "entry");
