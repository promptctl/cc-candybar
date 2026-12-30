import {
  firstEncounter,
  type Encounter,
  type Step,
  type TranslatingBox,
} from "@promptctl/candymotion";

const left = Symbol("travelling parcel");
const right = Symbol("moving gauge");
const box = { kind: "box", halfWidth: 0.1, halfHeight: 0.1 } as const;
const ms = (value: number): Step => ({ unit: "simulation ms", value });
const a = {
  id: left,
  shape: box,
  at: { frame: "world", x: -0.6, y: 0 },
  velocity: { frame: "world", xPerSecond: 12, yPerSecond: 0 },
} satisfies TranslatingBox<typeof left>;
const b = {
  id: right,
  shape: box,
  at: { frame: "world", x: 0, y: 0 },
  velocity: { frame: "world", xPerSecond: 2, yPerSecond: 0 },
} satisfies TranslatingBox<typeof right>;

function entry<A extends symbol, B extends symbol>(
  result: Encounter<A, B>,
  value: number,
) {
  if (
    result.kind !== "entry" ||
    result.time.unit !== "simulation ms" ||
    result.time.value !== value
  )
    throw Error(`expected a first entry at ${value} ms, got ${result.kind}`);
  return result;
}

const hit = entry(firstEncounter(a, b, ms(100)), 40);
const reverse = entry(firstEncounter(b, a, ms(100)), 40);
if (
  hit.a.frame.local !== left ||
  hit.b.frame.local !== right ||
  reverse.a.frame.local !== right ||
  reverse.b.frame.local !== left ||
  hit.a.x !== 0.1 ||
  hit.b.x !== -0.1 ||
  reverse.a.x !== hit.b.x ||
  reverse.b.x !== hit.a.x ||
  hit.a.y !== 0 ||
  hit.b.y !== 0
)
  throw Error("expected opposed local witnesses, also when reversed");

const stopped = { frame: "world", xPerSecond: 0, yPerSecond: 0 } as const;
for (const t of [0, 0.1]) {
  const sample = <Id extends symbol>(
    box: TranslatingBox<Id>,
  ): TranslatingBox<Id> => ({
    ...box,
    at: { ...box.at, x: box.at.x + box.velocity.xPerSecond * t },
    velocity: stopped,
  });
  if (firstEncounter(sample(a), sample(b), ms(0)).kind !== "miss")
    throw Error("expected separated discrete endpoints");
}

function moving(x: number) {
  return { ...a, velocity: { ...a.velocity, xPerSecond: x } };
}
entry(firstEncounter(moving(7), b, ms(100)), 80);
if (firstEncounter(moving(2), b, ms(100)).kind !== "miss")
  throw Error("a co-moving gap cannot close");
if (
  firstEncounter({ ...a, at: { ...a.at, x: -0.1 } }, b, ms(100)).kind !==
  "overlap"
)
  throw Error("expected initial overlap");

function zeroGap(x: number) {
  return { ...moving(x), at: { ...a.at, x: -0.2 } };
}
entry(firstEncounter(zeroGap(3), b, ms(0)), 0);
for (const speed of [0, 2]) {
  const result = firstEncounter(zeroGap(speed), b, ms(100));
  if (result.kind !== "touch" || result.time.value !== 0)
    throw Error("expected an initial boundary touch");
}

const small = { ...box, halfWidth: 0.05 };
const fixed = { ...b, shape: small, velocity: stopped };
const parcel = { ...moving(2), shape: small, at: { ...a.at, x: -0.3 } };
const nearEnd = firstEncounter(parcel, fixed, ms(100));
if (nearEnd.kind !== "entry" || Math.abs(nearEnd.time.value - 100) > 1e-6)
  throw Error("expected the represented 100 ms meeting");
if (
  firstEncounter(
    { ...parcel, at: { ...parcel.at, x: -0.3002 } },
    fixed,
    ms(100),
  ).kind !== "miss"
)
  throw Error("a truly later meeting cannot pass the horizon");

const exact = { ...small, halfWidth: 0.0625 };
const target = { ...fixed, shape: exact };
const source = { ...parcel, shape: exact, at: { ...parcel.at, x: -0.375 } };
entry(firstEncounter(source, target, ms(125)), 125);
if (firstEncounter(source, target, ms(125 - 2 ** -46)).kind !== "miss")
  throw Error("closed horizon must still exclude an earlier deadline");
const later = { ...target, shape: { ...exact, halfWidth: 0.0625 - 2 ** -57 } };
entry(firstEncounter(source, later, ms(126)), 125);
if (firstEncounter(source, later, ms(125)).kind !== "miss")
  throw Error("rounding the published instant cannot enlarge the horizon");

function shifted<Id extends symbol>(
  value: TranslatingBox<Id>,
): TranslatingBox<Id> {
  return {
    ...value,
    at: { ...value.at, x: value.at.x + 2 ** 40, y: value.at.y - 2 ** 40 },
  };
}
const translated = entry(
  firstEncounter(shifted(source), shifted(target), ms(125)),
  125,
);
if (translated.a.x !== exact.halfWidth || translated.b.x !== -exact.halfWidth)
  throw Error("local witnesses should survive common world translation");

function refused(query: () => unknown) {
  try {
    query();
  } catch (error) {
    if (error instanceof RangeError || error instanceof TypeError) return;
    throw error;
  }
  throw Error("accepted an incompatible encounter input");
}
refused(() => {
  // @ts-expect-error The translation needs a world point.
  firstEncounter({ ...a, at: { ...a.at, frame: { local: left } } }, b, ms(100));
});
refused(() => {
  // @ts-expect-error A host duration does not describe simulation time.
  firstEncounter(a, b, { unit: "host ms", value: 100 });
});
refused(() => {
  // @ts-expect-error This operation consumes the declared box geometry.
  firstEncounter({ ...a, shape: { ...box, kind: "plate" } }, b, ms(100));
});

function foreignWitness(_: {
  readonly frame: { readonly local: typeof right };
}) {}
// @ts-expect-error The first point belongs to the first local frame.
foreignWitness(hit.a);
