# @promptctl/candymotion

Describe subjects and the capabilities their consumers need using ordinary TypeScript data.
Importing the module starts no simulation and requires no host or renderer.

```ts
import type { Operation } from "@promptctl/candymotion";

const area: Operation<readonly [number, number], number> = ([w, h]) => w * h;
if (area([3, 4]) !== 12) throw Error("area");
// @ts-expect-error A rectangle also needs a height.
area([3]);
```

Run `npm test` with development dependencies installed to build, pack and
exercise these examples in an isolated consumer.

## Describe a sheet and its hinge

A symbol in the `id` field identifies a subject within a description. Authors choose their own data
and evolution rules. Here the outline and mechanics use the same local space.
The hinge needs two anchors. Only the drive requires a motor.

```ts
import type { Subject, State, Relationship, Operation } from "@promptctl/candymotion";

const sheet = Symbol("sheet"), base = Symbol("base"), pivot = Symbol("pivot");
type Anchor = { anchor: number };
type Sheet = Subject<typeof sheet, Anchor & {
  outline: { local: typeof sheet, width: number };
  motion: State<number, { local: typeof sheet, rule: "translation" }>;
}>;
const panel: Sheet = {
  id: sheet,
  anchor: 3,
  outline: { local: sheet, width: 4 },
  motion: { initial: 0, evolution: { local: sheet, rule: "translation" } },
};
const colored = { ...panel, paint: "blue" };
const width: Operation<Sheet, number> = s => s.outline.width;
if (width(panel) !== 4 || width(colored) !== 4) throw Error("width");

// A measurement authored without CandyMotion accepts either description.
const span = (part: Anchor) => part.anchor * 2;
if (span(panel) !== 6 || span(colored) !== 6) throw Error("anchor");

const stand: Subject<typeof base, Anchor> = { id: base, anchor: 1 };
type Hinge = Relationship<typeof pivot, {
  moving: Subject<typeof sheet, Anchor>;
  fixed: Subject<typeof base, Anchor>;
}>;
const hinge: Hinge = { id: pivot, endpoints: { moving: colored, fixed: stand } };
const powered = { ...hinge, motor: { speed: 2 } };
const drive: Operation<Subject<symbol, { motor: { speed: number } }>, number> =
  target => target.motor.speed;
if (drive(powered) !== 2) throw Error("motor");

// @ts-expect-error An unpowered hinge supplies no motor.
const motor: Parameters<typeof drive>[0] = hinge;
// @ts-expect-error A bare property carries no endpoint identity.
type LooseHinge = Relationship<typeof pivot, { moving: Anchor }>;
// @ts-expect-error Two anchors with the same shape can identify different subjects.
const wrongEnd: Hinge["endpoints"]["moving"] = stand;
// @ts-expect-error A representation in the base frame needs an explicit mapping.
const wrongSheet: Sheet = { ...panel, outline: { local: base, width: 4 } };
// @ts-expect-error Initial state needs an evolution rule.
const incomplete: Sheet["motion"] = { initial: 0 };
```
