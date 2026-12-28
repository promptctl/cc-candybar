# @promptctl/candymotion

Describe subjects and the capabilities their consumers need using ordinary TypeScript data.
Importing the module starts no simulation and requires no host or renderer.
A query holds its connections and reads the current accepted inputs on each
evaluation. Removing a required input also requires withdrawing or replacing
its query.

```ts
import { createWorld, type Operation } from "@promptctl/candymotion";

const area: Operation<readonly [number, number], number> = ([w, h]) => w * h;
if (area([3, 4]) !== 12) throw Error("area");
const lab = createWorld(Symbol());
const bound = lab.edit(d => {
  const width = d.install({id: Symbol(), initial: 3});
  const height = d.install({id: Symbol(), initial: 4});
  return { width, surface: d.bind(Symbol(), area, [width, height]) };
});
if (!bound.accepted) throw Error(bound.cause);
const { width, surface } = bound.result;
const before = lab.evaluate(surface);
if (!before.accepted || before.result !== 12) throw Error("bound area");
const edited = lab.set(width, 6);
const after = lab.evaluate(surface);
if (!edited.accepted || !after.accepted || after.revision !== edited.revision ||
    after.result !== 24) throw Error("live input");
// @ts-expect-error A rectangle also needs a height.
const incomplete: Parameters<typeof area>[0] = [3];
```

In the source checkout, run `npm test` from `packages/motion-v2` with development
dependencies installed to build, pack and exercise these examples in isolation.

## Describe a sheet and its hinge

A symbol in the `id` field identifies a subject within a description. Authors choose their own data
and evolution rules. Here the outline and mechanics use the same local space.
Width can be measured on any outline, including a stencil with no mechanics.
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
const width: Operation<{ width: number }, number> = outline => outline.width;
const stencil = { width: 4 };
if (width(panel.outline) !== 4 || width(colored.outline) !== 4 || width(stencil) !== 4)
  throw Error("width");
// @ts-expect-error The measurement still requires a width.
const unknownWidth: Parameters<typeof width>[0] = {};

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
const drive: Operation<{ motor: { speed: number } }, number> = target => target.motor.speed;
if (drive(powered) !== 2 || drive({ motor: { speed: 3 } }) !== 3) throw Error("motor");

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

## Describe a mechanical load

A receiver declares whether it takes a force (`N`) or an impulse (`N s`).
Place the load in world coordinates or in the target's own local frame.
A mapping has independent input and output frames. It can be authored without
knowing which integration will eventually consume the description.

```ts
import type { AppliedLoad, LoadReceiver, Operation, Point, Quantity } from "@promptctl/candymotion";

const plateId = Symbol("plate"), grainId = Symbol("grain");
const plate = { id: plateId, accepts: "N" } as const satisfies LoadReceiver;
const grain = { id: grainId, accepts: "N s" } as const satisfies LoadReceiver;
type Local = Point<{ local: typeof plateId }>;
const project: Operation<Local, Point<"screen">> =
  p => ({ frame: "screen", x: 10 * p.x, y: 10 * p.y });
const port: Local = { frame: { local: plateId }, x: 1, y: 2 };
const pixel = project(port);
if (pixel.x !== 10 || pixel.y !== 20) throw Error("projection");

const force: AppliedLoad<typeof plate> = {
  target: plate, at: port,
  x: { unit: "N", value: 5 }, y: { unit: "N", value: 0 },
};
const push: AppliedLoad<typeof grain> = {
  target: grain, at: { frame: "world", x: 3, y: 4 },
  x: { unit: "N s", value: 0.4 }, y: { unit: "N s", value: 0 },
};
const brightness: Quantity<"brightness"> = { unit: "brightness", value: 0.8 };
const impulse: Operation<Quantity<"N s">, number> = amount => amount.value;
if (impulse(push.x) !== 0.4 || force.at.x !== 1) throw Error("load");

// @ts-expect-error The projection consumes a plate-local point.
const projectedTwice: Parameters<typeof project>[0] = pixel;
// @ts-expect-error A screen result needs an explicit inverse mapping.
const back: Local = pixel;
// @ts-expect-error A displayed pixel is not a physical application point.
const displayed: typeof force = { ...force, at: pixel };
// @ts-expect-error A local application point belongs to the specific receiver.
const other: typeof push = { ...push, at: port };
// @ts-expect-error A load must say where it acts.
const missing: typeof push = { target: grain, x: push.x, y: push.y };
// @ts-expect-error An impulse cannot be integrated a second time as force.
const mixed: typeof force = { ...force, x: push.x };
// @ts-expect-error Brightness cannot supply mechanical impulse.
const spark: typeof push = { ...push, x: brightness };
// @ts-expect-error A visual value is not a physical edit.
const edit: AppliedLoad<typeof grain> = brightness;
// @ts-expect-error Naming a subject alone does not make it a load receiver.
type Unsupported = AppliedLoad<{ id: typeof grainId }>;
```

A single input may accept either complete description. The target determines
which measurements and local frame go with it.

```ts
import type { AppliedLoad, LoadReceiver } from "@promptctl/candymotion";

const a = Symbol("a"), b = Symbol("b");
const push = { id: a, accepts: "N s" } as const;
const press = { id: b, accepts: "N" } as const;
type Input = AppliedLoad<typeof push | typeof press>;
const local = { frame: { local: a }, x: 0, y: 0 } as const;
const hit: AppliedLoad<typeof push> = {
  target: push, at: local,
  x: { unit: "N s", value: 1 }, y: { unit: "N s", value: 0 },
};
const accepted: Input = hit;
// Paint on the provider creates no new requirement for a sender.
const painted = { ...push, paint: "red" };
const sameInput: AppliedLoad<typeof painted> = hit;
// @ts-expect-error A union of receivers still requires the matching load.
const crossed: Input = { ...hit, target: press };
// @ts-expect-error Only the second target takes a force.
const swapped: Input = { target: { id: a, accepts: "N" }, at: local, x: { unit: "N", value: 1 }, y: { unit: "N", value: 0 } };
// @ts-expect-error Even a generic receiver cannot mix force and impulse.
const mixed: AppliedLoad<LoadReceiver> = { ...hit, y: { unit: "N", value: 0 } };

// A provider may leave the decision open until it prepares the load.
type Choice = { id: typeof a | typeof b, accepts: "N" | "N s" };
const ready: AppliedLoad<Choice> = hit;
// @ts-expect-error Both components must use the unit chosen by the receiver.
const mixedAxes: AppliedLoad<Choice> = { ...hit, y: { unit: "N", value: 0 } };
// @ts-expect-error The receiver chooses the unit for the entire load.
const wrongUnit: AppliedLoad<Choice> = { ...hit, target: { id: a, accepts: "N" } };
// @ts-expect-error The application point belongs to the chosen receiver.
const wrongFrame: AppliedLoad<Choice> = { ...hit, target: { id: b, accepts: "N s" } };
```

## Bind a property to geometry

A corner describes one use of a point by a face. Here two faces share a point
but use opposite ends of the artwork. The consumer supplies a face lookup
explicitly when a per-face value should apply to each corner.

```ts
import type { Attribute, Point, Quantity, Selection } from "@promptctl/candymotion";

const sheet = Symbol("sheet"), copy = Symbol("copy");
type UV = Point<"artwork">;
const corner = { representation: sheet, domain: "corner" } as const;
const face = { representation: sheet, domain: "face" } as const;
type Corner = typeof corner & { id: symbol };
type Face = typeof face & { id: symbol };
const origin = { representation: sheet, domain: "point", id: Symbol() } as const;
const left: Face = { ...face, id: Symbol() };
const right: typeof left = { ...left, id: Symbol() };
const a = { ...corner, id: Symbol(), point: origin, face: left } as const;
const b = { ...a, id: Symbol(), face: right };
// Only the storage provider knows the order and stride of its corners.
function coordinates(ids: readonly symbol[], packed: Float32Array): Attribute<Corner, Float32Array> {
  return { ...corner, read({ id }) {
    const slot = ids.indexOf(id);
    if (slot < 0) throw RangeError("unknown corner");
    return packed.subarray(2 * slot, 2 * slot + 2);
  }};
}
const storage = new Float32Array([0, 0, 1, 0]);
const packed = coordinates([a.id, b.id], storage);
const reversed = coordinates([b.id, a.id], new Float32Array([1, 0, 0, 0]));
if (packed.read(a).buffer !== storage.buffer || packed.read(b).buffer !== storage.buffer)
  throw Error("borrowed seam");

function artwork(source: typeof packed): Attribute<Corner, UV> {
  return { ...corner, read(c) {
    const [x, y] = source.read(c);
    return { frame: "artwork", x, y };
  }};
}
for (const source of [packed, reversed]) {
  const ink = artwork(source);
  if (a.point !== b.point || ink.read(a).x !== 0 || ink.read(b).x !== 1) throw Error("seam");
}

const ink = artwork(packed);
const first = ink.read(a), last = ink.read(b);
const faceInk: Attribute<Face, UV> = {
  ...face,
  read: f => f.id === left.id ? last : first,
};
const converted: Attribute<typeof corner & { face: Face }, UV> = {
  ...corner,
  read: c => faceInk.read(c.face),
};
if (converted.read(a).x !== 1 || converted.read(b).x !== 0) throw Error("face lookup");
const third = { ...a, id: Symbol() };
if (converted.read(third) !== last) throw Error("reused face");

// Direct ink needs no topology. Face lookup needs no corner identity.
if (ink.read({ ...corner, id: a.id }).x !== first.x ||
    converted.read({ ...corner, face: left }) !== last) throw Error("independent readers");

const piece: Selection<typeof sheet, "piece"> = { representation: sheet, domain: "piece" };
const mass: Attribute<typeof piece, Quantity<"kg">> = {
  ...piece, read: () => ({ unit: "kg", value: 2 }),
};
if (mass.read(piece).value !== 2) throw Error("mass");
const height: Attribute<Selection<typeof sheet, "point">, number> = {
  representation: sheet, domain: "point", read: () => 3,
};
const instance = { representation: sheet, domain: "instance" } as const;
const visible: Attribute<typeof instance, boolean> = { ...instance, read: () => true };
if (height.read(origin) !== 3 || !visible.read(instance)) throw Error("domain");

// @ts-expect-error A face cannot supply independent values at its corners.
const implicit: typeof ink = faceInk;
// @ts-expect-error The point alone does not specify either corner.
const pointOnly: Parameters<typeof ink.read>[0] = origin;
// @ts-expect-error A copied shape has its own representation.
const foreign: Parameters<typeof ink.read>[0] = { ...a, representation: copy };
// @ts-expect-error Per-instance data cannot supply a piece property.
const wrongDomain: Parameters<typeof mass.read>[0] = instance;

// The provider supports several domains. This binding selects just one.
type Available = Selection<typeof sheet | typeof copy, "face" | "corner">;
const shade: Attribute<Available, number> = { ...face, read: () => 1 };
if (shade.read(left) !== 1) throw Error("shade");
// @ts-expect-error This binding selected the face domain.
const cornerShade: Parameters<typeof shade.read>[0] = a;
// @ts-expect-error The copied sheet was available but was not selected.
const otherShade: Parameters<typeof shade.read>[0] = { ...face, representation: copy };
```

A selection can address a batch. The provider holds the storage. The reader
can use another provider without changing its selection or copying the array.

```ts
import type { Attribute, Selection } from "@promptctl/candymotion";

const cloud = Symbol("cloud"), tileId = Symbol("tiles");
const points: Selection<typeof cloud, "point"> = { representation: cloud, domain: "point" };
const heights = new Float32Array([2, 5, 8]);
type Elevation = Attribute<typeof points, Float32Array>;
const elevation: Elevation = { ...points, read: () => heights };
const buffer = new Float32Array([0, 2, 5, 8]);
const window = buffer.subarray(1);
const revised: Elevation = { ...points, read: () => window };
const read = (source: Elevation) => source.read(points);
if (read(elevation) !== heights || read(revised) !== window) throw Error("copy");
// @ts-expect-error The same storage attached to another cloud is a different selection.
const elsewhere: Parameters<typeof elevation.read>[0] = { ...points, representation: Symbol("other") };
const tiles = { representation: tileId, domain: "face" } as const;
type Either = Attribute<typeof points | typeof tiles, Float32Array>;
const allowed: Either = elevation;
// @ts-expect-error One selection cannot borrow the other selection's domain.
const crossed: Either = { representation: cloud, domain: "face", read: () => heights };
```

## Follow material through a split

A `SurfacePoint` identifies a face and a position in the same representation.
Use `Partition.sourceAt` to sample captured ink at an inherited location.
A new surface takes its own appearance. Use `Partition.survivors` to resolve
a support. A shared point needs a choice, even when the coordinates agree.

The [headless example](https://github.com/promptctl/cc-candybar/blob/main/packages/motion-v2/test/consumer/partition.ts)
applies both operations to one supplied ring split in both storage orders.

## Edit an installed subject

The authored name can be reused. An accepted reference addresses one
installation in one world. A value edit preserves it. Replacement returns a
fresh reference and retires the original. Numbers and other primitive values
travel directly. For objects, supply a pure `capture` operation that returns
an independent value for installation, edits and reads.

```ts
import { createWorld } from "@promptctl/candymotion";

const lab = Symbol("lab"), sheet = Symbol("sheet");
const world = createWorld(lab);
const panel = { id: sheet, initial: 4 };
const installed = world.install(panel);
if (!installed.accepted) throw Error(installed.cause);
const original = installed.result;
const edited = world.set(original, 5);
if (!edited.accepted || edited.result !== original) throw Error("edit");
const next = world.replace(original, panel);
if (!next.accepted) throw Error(next.cause);
if (world.set(original, 6).accepted) throw Error("retired");
const current = world.read(next.result);
if (!current.accepted || current.result !== 4) throw Error("replacement");
```

## Edit a connected group

A draft gives each new subject a local name. Return the names you want to
keep. Success resolves them to live references at the same revision. A
relationship requires each endpoint to remain usable across later edits.

```ts
import { createWorld } from "@promptctl/candymotion";

const lab = Symbol("lab"), body = Symbol("body"), joint = Symbol("joint");
const world = createWorld(lab);
const anchor = { accepts: (height: number) => height >= 0 };
const group = world.edit(draft => {
  const left = draft.install({ id: body, initial: 2 });
  const right = draft.install({ id: body, initial: 6 });
  const spring = draft.connect({
    id: joint,
    endpoints: { left, right },
    requirements: { left: anchor, right: anchor },
  });
  return { left, spring };
});
if (!group.accepted) throw Error(group.cause);
const { left, spring } = group.result;
if (world.withdraw(left).accepted) throw Error("dangling spring");
const removed = world.edit(draft => {
  draft.withdraw(left);
  draft.withdraw(spring);
  return {};
});
if (!removed.accepted || world.size !== 1) throw Error("scoped withdrawal");
```

A resource provider registers each acquired use during preparation. Returning
a reason or throwing refuses the proposal and releases its provisional uses.
A release can itself fail. Check `releaseError` on the outcome for those
errors. An accepted replacement still carries its live reference and revision.
A refusal still identifies the original cause.

## Choose when to read an input

Use `accepted` for a value at the beginning of a round. Use `current` to
request a result produced in that round. Initialize destinations first, then
declare the producers and consumers in either order. A call to `compute`
publishes the affected results together. A changed output feeds its
`accepted` readers on the next round. Repeating an identical stored value
(`Object.is`) creates no further work for those readers. A capture that
produces a new object counts as a change.

```ts
import { accepted, createWorld, current, type Operation } from "@promptctl/candymotion";

const world = createWorld(Symbol());
const twice: Operation<{ x: number }, number> = ({ x }) => 2 * x;
const plusOne: typeof twice = ({ x }) => x + 1;
const graph = world.edit(d => {
  const x = d.install({ id: Symbol(), initial: 2 });
  const early = d.install({ id: Symbol(), initial: 0 });
  const late = d.install({ id: Symbol(), initial: 0 });
  d.derive(Symbol(), late, twice, { x: current(x) });
  d.derive(Symbol(), early, twice, { x: accepted(x) });
  d.derive(Symbol(), x, plusOne, { x: accepted(x) });
  return { early, late };
});
if (!graph.accepted || !world.compute().accepted) throw Error("calculation");
const early = world.read(graph.result.early);
const late = world.read(graph.result.late);
if (!early.accepted || early.result !== 4 || !late.accepted || late.result !== 6)
  throw Error("input timing");
```

## Advance the same simulation at different playback rates

A world starts at tick zero. Choose its fixed step in nanoseconds (10 ms by
default). Use `compute(n)` for n headless steps, or `elapse(ns, settings)` for
a host duration. The old playback rate applies to that duration. Settings
take effect for the next duration. Pausing still permits edits.
Accepted results carry both a `tick` and a `revision`. An edit can change
the revision at the same tick. Across a span with no pending calculations
only the clock advances.

```ts
import { createWorld, tick } from "@promptctl/candymotion";

const ms = 1_000_000n;
const lab = createWorld(Symbol(), {stepNs: 10n * ms});
lab.elapse(15n * ms, {paused: true});
lab.elapse(1_000n * ms, {paused: false, rate: {numerator: 1n, denominator: 2n}});
if (lab.clock.tick.value !== 1 || lab.delayNs(tick(4)) !== 50n * ms)
  throw Error("fractional time was lost");
```

`pendingNs` holds the exact unspent simulation duration as a fraction.
Set `maxSteps` on a host call to spread catch-up over several calls. A refused
step leaves earlier accepted steps in place. Repair the cause and call
`elapse(0n)` to use the remaining balance. `delayNs` rounds a host delay up
to whole nanoseconds and returns `undefined` during pause. It throws a
`RangeError` if that rounding would advance past the last safe integer tick.

## Advance private state

A participant receives the prior state of its installation, its resolved
inputs and one simulation interval. The endpoints of a coupled result
belong to the same producer. The world publishes the proposed history and
all outputs together. Internal subdivisions are the participant’s choice.

```ts
import { accepted, createWorld, type Participant } from "@promptctl/candymotion";

const lab = createWorld(Symbol());
const motor: Participant<symbol, number, {speed: number}, readonly [number]> = {
  id: Symbol(), initial: 0,
  initialNeeds: [{kind:"advance",cause:"initial step"}],
  evolution(x, {speed}, interval) {
    const next = x + speed * Number(interval.stepNs) / 1e9;
    return { kind: "advance", needs:[{kind:"advance",cause:"ongoing motion"}], next, output: [next] };
  }
};
const setup = lab.edit(d => {
  const x = d.install({id: Symbol(), initial: 0});
  const speed = d.install({id: Symbol(), initial: 100});
  d.evolve(motor, {speed: accepted(speed)}, [x]);
  return {x};
});
if (!setup.accepted || !lab.compute(2).accepted) throw Error("motor");
const position = lab.read(setup.result.x);
if (!position.accepted || position.result !== 2) throw Error("wrong distance");
```

Use `capture` to give an installation independent reference data. Keep any
proposed state in the supplied copy until acceptance. Return
`{kind: "refuse", cause}` when the step is safe to retry. Returning
`{kind: "fault", cause}` or throwing from the evolution stops advances and
edits. Inspect `world.fault` and the last accepted readings before disposal.

## Move a quantity between receivers

Specify the signed amount once. A transfer delivers its negative to the
first endpoint and its positive to the second. Each receiver gets a single
batch in the order you submit contributions within the edit. Its rule owns
the combination, the representation and the decision to keep, retire or
refuse. A refusal leaves both endpoints untouched.

```ts
import { createWorld, type Combine } from "@promptctl/candymotion";

const lab = createWorld(Symbol());
const add: Combine<number, "N s"> = (prior, batch) => ({
  kind: "keep",
  value: batch.reduce((p, entry) => p + entry.amount.value, prior),
});
const result = lab.edit(d => {
  const left = d.receiver({id: Symbol(), initial: 10}, add);
  const right = d.receiver({id: Symbol(), initial: 0}, add);
  d.transfer({amount: {unit: "N s", value: 1}}, left, right);
  return {left, right};
});
if (!result.accepted || result.accounting.length !== 1) throw Error("transfer");
const right = lab.read(result.result.right);
if (!right.accepted || right.result !== 1) throw Error("missing credit");
```

Use `external` with a signed contribution, receiver and named source or
outlet for a change across the world boundary. A coupled computation can
instead report `exchanges` with zero-based output positions `from` and
`to` plus the measured `quantity`. Those results are already integrated.
The command’s `accounting` lists the accepted changes with their ticks
and revisions, including completed intervals before a later refusal.

## Follow values and occurrences

Give a view `lab.observer`. It can read or evaluate, watch a tuple from the
current revision onward, or collect occurrences since subscription. Each
cursor supplies producer order for ties. Physical time within an interval
takes precedence. A solver reports `events` as pairs of `event` and
`offsetNs` from the start of the interval.

```ts
import { createWorld, Events } from "@promptctl/candymotion";

const lab = createWorld(Symbol());
const signal = new Events((load: number) => load);
const bond = lab.install({id: Symbol(), initial: 4});
if (!bond.accepted) throw Error(bond.cause);
const cursor = lab.observer.occurrences(signal, [bond.result]);
if (!cursor.accepted) throw Error(cursor.cause);
const change = lab.edit(d => {
  d.emit(bond.result, signal.of(4));
  d.withdraw(bond.result, "broken");
  return {};
});
if (!change.accepted) throw Error(change.cause);
const [failure, end] = cursor.result.take();
if (failure?.kind !== "event" || failure.value !== 4 ||
    end?.kind !== "retired" || end.cause !== "broken") throw Error("missing facts");
```

A watch reports an initial value and each accepted change to its inputs.
Call the returned function to stop. A controller can call `lab.respond`
during delivery to queue an edit. Its promise reports the result after
all observers see the revision. Throwing listeners appear in the calling
operation’s `observationError`. A cursor retains unread facts through
retirement. Calling `unsubscribe()` discards them.

## Let the host sleep

Declare `initialNeeds` on each participant. Every successful evaluation
replaces its needs. Use `advance` for another interval, `change` for a
named input, `at` for a future tick and an empty array for no work.
Each need explains its cause. Only timed work requests a physical wake.

```ts
import { accepted, createWorld, tick, type Participant } from "@promptctl/candymotion";

const lab = createWorld(Symbol());
const wait = {kind: "change", input: "load", cause: "new load"} as const;
const counter: Participant<symbol, number, {load: number}, readonly [number]> = {
  id: Symbol(), initial: 0,
  initialNeeds: [wait, {kind: "at", tick: tick(4), cause: "sample"}],
  evolution(n, {load}, time) {
    const next = n + load;
    return {kind: "advance", next, output: [next], needs: [wait]};
  }
};
const setup = lab.edit(d => {
  const load = d.install({id: Symbol(), initial: 3});
  const count = d.install({id: Symbol(), initial: 0});
  d.evolve(counter, {load: accepted(load)}, [count]);
  return {load, count};
});
if (!setup.accepted || lab.wake?.delayNs !== 40_000_000n) throw Error("wake");
if (!lab.elapse(40_000_000n).accepted || lab.wake) throw Error("still running");
const count = lab.read(setup.result.count);
if (!count.accepted || count.result !== 3) throw Error("lost sample");
if (!lab.set(setup.result.load, 2).accepted || !lab.compute().accepted)
  throw Error("input");
```

After a host callback supply elapsed time before editing. Recompute the
timer from `lab.wake` after every call. An absent wake lets the host cancel
its timer. Pausing retains the needs. A deadline arrives with
`time.kind === "deadline"`, equal endpoints and zero elapsed nanoseconds.
An interval covers one positive step. An input changed by a deadline can
start motion on the next interval.

Use `d.setAt(id, tick, target, value, cause)` or
`d.withdrawAt(id, tick, target, cause)` for future edits. Withdraw the
returned admission to cancel a request. At a tick the world publishes
the arriving interval, processes queued edits in order, then services
surviving deadlines. A refusal leaves the request due for retry.

A pending edit follows one lifetime. If its target retires, the request
ends with cause `target retired`. If a live connection prevents a scheduled
withdrawal, remove the connection or cancel the request. Retry the current
tick with `compute(0)`. Earlier queued edits still precede listener responses.

## Find out why a world is running

Use `observer.inspect()` for the current members, associations,
computations, ready causes, waits, scheduled operations and host wake.
A paused world can have ready computations with no timer. Subscribe with
`observer.trace` to retain evidence from later accepted revisions. The
trace connects evaluated inputs and outputs, changed quantities, transfers,
retirements and occurrence identities to the work that produced them.

```ts
import { accepted, createWorld, type Trace } from "@promptctl/candymotion";

const lab = createWorld(Symbol());
const setup = lab.edit(d => {
  const width = d.install({id: Symbol(), initial: 3});
  const area = d.install({id: Symbol(), initial: 0});
  const cover = d.derive(Symbol(), area, ({w}: {w: number}) => 2*w, {w: accepted(width)});
  return {cover};
});
if (!setup.accepted) throw Error(setup.cause);
const view = lab.observer;
if (view.inspect().ready[0]?.participant !== setup.result.cover) throw Error("producer");
const samples: Trace[] = [];
const watch = view.trace(sample => samples.push(sample));
if (!watch.accepted || !lab.compute().accepted) throw Error("trace");
watch.result();
const coverage = samples[0]?.evaluations[0];
if (coverage?.inputs[0]?.read() !== 3 || coverage.outputs[0]?.read() !== 6 ||
    view.inspect().wake) throw Error("coverage");
```

A trace starts at subscription. The captured readers recall the cells
used by that evaluation. They cannot reconstruct an unobserved revision.

Trace events follow physical time. Use an occurrence cursor to choose how
producers break ties. If the host clock cannot express a delay near the
last supported tick, inspection reports `wakeError` alongside the schedule.

## Continue in a fresh world

Request `"exact"` for an in-memory checkpoint in the same environment
with the same definitions and future inputs. Name the admissions and
simulation cursors you need in the restored branch. Membership, work,
eligibility and claims survive whether or not you select a handle.
A restore gives each saved lifetime a fresh binding in the new world.

```ts
import { createWorld, tick } from "@promptctl/candymotion";

const lab = createWorld(Symbol());
const start = lab.edit(d => {
  const x = d.install({id: Symbol(), initial: 2});
  d.setAt(Symbol(), tick(3), x, 9, "move target");
  return {x};
});
if (!start.accepted) throw Error(start.cause);
lab.elapse(15_000_000n);
const saved = lab.checkpoint("exact", {x: start.result.x});
if (!saved.accepted) throw Error(saved.cause);
lab.dispose();
const branch = saved.result.restore(Symbol());
if (!branch.accepted) throw Error(branch.cause);
const {world, bindings} = branch.result;
if (world.wake?.delayNs !== 15_000_000n) throw Error("clock");
world.elapse(15_000_000n);
const result = world.read(bindings.x);
if (!result.accepted || result.result !== 9) throw Error("pending input");
```

A participant declares `continuation: "exact"` when its stable rule,
independent captured history (including its random state) and declared
inputs determine the next result. Keep ordinary values, payloads and
stateless operations independent of host state. Use connections and
query bindings for references to other live subjects. A resource
provider can declare the same capability when a fresh preparation is
equivalent. A failed preparation releases that attempt’s acquisitions.

Select an occurrence cursor to keep its unread facts and live producer
order. New readers start empty. Reconnect the host with fresh listeners
and use the restored wake. Checkpointing refuses unsupported contributors
and a controller response still waiting behind a refused input.
