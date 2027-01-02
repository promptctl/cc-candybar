# @promptctl/candymotion

Describe subjects and the capabilities their consumers need using ordinary TypeScript data.
Importing the module starts no simulation and requires no host or renderer.

```ts
import type { Operation } from "@promptctl/candymotion";

const area: Operation<readonly [number, number], number> = ([w, h]) => w * h;
if (area([3, 4]) !== 12) throw Error("area");
// @ts-expect-error A rectangle also needs a height.
const incomplete: Parameters<typeof area>[0] = [3];
```

Run `npm test` in `packages/motion-v2` with development dependencies installed.
It packs the library and compiles these examples against a clean installation.
The headless application in `example/position.ts` reads a point's x coordinate.

Geometry and the base package work without Rapier. For mechanics, install
`@promptctl/rapier2d-compat@0.21.0-promptctl.10` beside CandyMotion. The
optional `@promptctl/candymotion/rapier` entry exports `loadRapier()`.
Concurrent calls share an attempt. A failed attempt rejects every caller
with its cause and a new call can retry. Use the returned module directly.
Its initialization belongs to that instance. Each simulation still owns
and frees its own world. See `example/rapier.ts` for two bodies using the
same horizontal measurement.
After a quarter second the moving body reaches x = 0.75 and the fixed body
stays at zero.

## Describe a sheet and its hinge

A symbol in the `id` field identifies a subject within a description. Authors choose their own data
and evolution rules. Here the outline and mechanics use the same local space.
Width can be measured on any outline, including a stencil with no mechanics.
The combined width of two copies needs only that number.
The hinge needs two anchors. Measuring motor speed takes just a reading.
In `example/suspension.ts`, a speed command also identifies the powered hinge.
The sheet's selected point anchors the hinge and locates an impulse.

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
type Outline = { readonly width: number };
const width: Operation<Outline, number> = outline => outline.width;
const twice: Operation<number, number> = size => size * 2;
const pairWidth = (outline: Outline) => twice(width(outline));
const stencil = { width: 3 };
const blue = { ...stencil, paint: "blue" };
const red = { ...blue, paint: "red" };
if (twice(3) !== 6 || twice(4) !== 8) throw Error("pair width");
for (const outline of [stencil, blue, red])
  if (pairWidth(outline) !== 6) throw Error("stencil width");
if (pairWidth(panel.outline) !== 8 || pairWidth(colored.outline) !== 8)
  throw Error("sheet width");

let size = 3, reads = 0;
const stored = {
  get width() { reads++; return size },
  get paint(): never { throw Error("unrelated paint read") },
};
if (pairWidth(stored) !== 6) throw Error("stored width");
size = 4;
if (pairWidth(stored) !== 8 || reads !== 2) throw Error("changed width");
// @ts-expect-error The measurement still requires a width.
const unknownWidth: Parameters<typeof width>[0] = {};

// The same calculation gives the span between two symmetric mounting points.
const span = (part: Anchor) => twice(part.anchor);
if (span(panel) !== 6 || span(colored) !== 6 || span({ anchor: 2 }) !== 4)
  throw Error("anchor");

const stand: Subject<typeof base, Anchor> = { id: base, anchor: 1 };
type Hinge = Relationship<typeof pivot, {
  moving: Subject<typeof sheet, Anchor>;
  fixed: Subject<typeof base, Anchor>;
}>;
const hinge: Hinge = { id: pivot, endpoints: { moving: colored, fixed: stand } };
const powered = { ...hinge, motor: { speed: 2 } };
const motorSpeed: Operation<{ motor: { speed: number } }, number> = target => target.motor.speed;
if (motorSpeed(powered) !== 2 || motorSpeed({ motor: { speed: 3 } }) !== 3) throw Error("motor");

// @ts-expect-error An unpowered hinge supplies no motor.
const motor: Parameters<typeof motorSpeed>[0] = hinge;
type LooseHinge = Relationship<typeof pivot, { moving: Anchor }>;
// @ts-expect-error A bare property carries no endpoint identity.
const loose: LooseHinge = { id: pivot, endpoints: { moving: { anchor: 3 } } };
const pin = Symbol("pin");
type Mount = Relationship<typeof pivot, readonly [Sheet, typeof stand] | { [pin]: Sheet }>;
const pair: Mount = { id: pivot, endpoints: [panel, stand] };
const single: Mount = { id: pivot, endpoints: { [pin]: panel } };
type Broken = Relationship<typeof pivot, { moving: Sheet } | { moving: Sheet, [pin]: number }>;
// @ts-expect-error Every declared alternative must identify all of its endpoints.
const hidden: Broken = { id: pivot, endpoints: { moving: panel, [pin]: 1 } };
type Disjoint = Relationship<typeof pivot, { moving: Sheet } | { fixed: number }>;
// @ts-expect-error A different set of role names cannot hide a number.
const invalid: Disjoint = { id: pivot, endpoints: { fixed: 1 } };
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

// Checking the port selects the entire receiver for the corresponding load.
function atOrigin(target: LoadReceiver): AppliedLoad<LoadReceiver> {
  const at: Point<"world"> = { frame: "world", x: 0, y: 0 };
  if (target.accepts === "N") return { target, at, x: force.x, y: force.y };
  return { target, at, x: push.x, y: push.y };
}
if (atOrigin(plate).x !== force.x || atOrigin(grain).x !== push.x) throw Error("receiver");

// @ts-expect-error The projection consumes a plate-local point.
const projectedTwice: Parameters<typeof project>[0] = pixel;
// @ts-expect-error A screen result needs an explicit inverse mapping.
const back: Local = pixel;
// @ts-expect-error A displayed pixel is not a physical application point.
const displayed: typeof force = { ...force, at: pixel };
// @ts-expect-error A local application point belongs to the specific receiver.
const other: typeof push = { ...push, at: port };
// A world point is meaningful even if the specific receiver is still unknown.
const worldLoad: AppliedLoad<LoadReceiver> = { ...force, at: { frame: "world", x: 1, y: 2 } };
// @ts-expect-error A receiver without a known identity cannot establish a local match.
const unbound: AppliedLoad<LoadReceiver> = { ...push, at: port };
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

## Project a mark and find the face under it

Give each view its own symbol. Its eye looks along +z in world metres,
with +x to the right and +y up. Backing pixels start at the upper left
and increase downwards. The right and bottom edges are outside the view.
Projection clips points at or behind the eye. A pixel gives a ray, so
you also need a surface to recover a mark.

```ts
import { perspective, Region, type Point, type Quantity, type SpatialPlane } from "@promptctl/candymotion";

const windowId = Symbol("overview"), stock = Symbol("sign");
const px = (value: number): Quantity<"px"> => ({ value, unit: "px" });
const camera = perspective(windowId, [0, 0, 0], {
  width: px(200), height: px(120), focalLength: px(100),
});
const pixel = camera.project([1, .5, 4]);
if (!pixel || pixel.x !== 125 || pixel.y !== 47.5) throw Error("projection");
const line = camera.ray(pixel)!;
const plane: SpatialPlane<typeof stock> = {
  frame: stock, origin: [0, 0, 4], u: [2, 0, 0], v: [1, 1, 0],
};
const mark = line.intersect(plane);
if (!mark || mark.local.x !== .25 || mark.local.y !== .5) throw Error("ruler");

const at = (x: number, y: number): Point<typeof stock> => ({ frame: stock, x, y });
const region = new Region(stock, [[at(0,0), at(1,0), at(1,1), at(0,1)]]);
const front = Symbol("printed side");
const result = line.frontmost([{
  plane, region, face: { representation: stock, domain: "face", id: front },
}]);
if (result.kind !== "unique" || result.value.face.id !== front) throw Error("face");
```

The two plane vectors give the world displacement for a unit step in
each local direction. They can have different lengths and need not be
perpendicular. `intersect` measures an unbounded plane. Parallel rays
and intersections behind the eye give no point. Depth is measured
along +z from the eye in metres.

`frontmost` accepts faces from different local frames together. Each face,
plane and region must agree on their frame. The ray tests each region at
the exact local intersection. Walls count and holes let a ray through.
Read the nearest surface point in its own frame,
all equally near choices, or a missing result. Submission order gives
no priority. See `example/perspective.ts` for two cameras, a turning sign,
a shared depth and a provider that reuses its row.

## Give a gauge two legends

Keep the instrument reading and choose a ramp for each legend. The same
25 occupies a quarter of one scale and half of the other.

```ts
import { colourRamp, colourTransform, linearRGB } from "@promptctl/candymotion";

const scale = (limit: number) => colourRamp(
  { at: 0, colour: linearRGB(0, 0, 0) },
  { at: limit, colour: linearRGB(1, 1, 1) },
);
const reading = 25;
const normal = scale(100)(reading);
const detail = scale(50)(reading);
if (normal.r !== .25 || detail.r !== .5) throw Error("scale");

const window = colourTransform("srgb");
if (window.convert(detail).g.toFixed(3) !== "0.735") throw Error("display");
```

Give both stops and the reading in the same units. The ramp captures
the stop colours and interpolates between them in linear sRGB. Values
outside the interval take the nearest end colour. A printer can supply
fractional progress on [0,1] without installing an instrument.

Select `"srgb-linear"` to retain linear channels or `"srgb"` to apply the
[sRGB transfer function](https://www.w3.org/TR/css-color-4/#color-conversion-code)
after mixing. An unavailable conversion returns the requested name in
`unavailable`. Keep the linear sample for the next repaint. In
`example/colour.ts`, switching one window leaves the other window and
the instrument idle.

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
const first: UV = { frame: "artwork", x: 0, y: 0 };
const last: UV = { ...first, x: 1 };
const ink: Attribute<Corner, UV> = {
  ...corner,
  read: c => c.id === a.id ? first : last,
};
if (a.point !== b.point || ink.read(a).x !== 0 || ink.read(b).x !== 1) throw Error("seam");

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
if (ink.read({ ...corner, id: a.id }) !== first ||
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
// @ts-expect-error A bound reader needs a particular representation.
const unbound: Attribute<Selection<symbol, "face">, number> = { ...face, read: () => 1 };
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

## Follow a material split

Use `translatedPartition` for a supplied set of faces that keep their orientation.
Each result face supplies its coverage in local coordinates and the source location
of its origin, or declares a newly exposed surface. Face keys belong to one
representation. An uncovered location has no sample. A covered cut face has
a sample with no inherited artwork. An incompatible frame raises a `RangeError`.

In `example/ring.ts`, `sourceAt` traces lettering back to the original sheet.
The anchor uses `survivors` on the same partition. At the cut, the anchor needs
an explicit choice between both front faces. The example moves the packed
records and repeats both queries without a renderer or physics engine.

## Propagate a crack through a sheet

Use `partitionAtSites` to discretize the unbroken sheet in metres. Give
`propagateFracture` that division, its properties and an opening pulse.
The initial partition describes neighbours. Only `result.separation`, when
present, supplies a division to install with `onCarrier`. Draw
`result.cracks` in time order even if the sheet stays connected.

```ts
const stock = physicalMaterials.wood;
const thickness = {unit: "m", value: 0.0004} as const;
const kilogramsPerSquareMetre = surfaceDensity(stock, thickness);
const grain = materialPatterns.wood;
const sheet = prepareFractureSheet(mesh, stock, grain, hit, Math.PI / 4);
const result = propagateFracture(sheet.mesh, {
  thickness,
  density: stock.density,
  material: sheet.material,
}, {
  energy: {unit: "J", value: 10},
  duration: {unit: "s", value: 0.05},
  profile: radialPulse(hit, {unit: "m", value: 0.36}),
});
```

Use the same mass per area for the intact lamina and its released pieces.
`surfaceDensity` needs only density and thickness. The built-in physical
samples have representative densities and intentionally softened effective
stiffness and strength for interactive use. They illustrate relative
responses and have no calibration to commercial grades.

Preparation follows [Houdini’s material fracture approach](https://www.sidefx.com/docs/houdini/nodes/sop/rbdmaterialfracture.html).
Choose coarse blocks and local chips, spokes and intermittent rings, grain
and splinters with one or more ply angles, or seams on a ductile sheet.
Spacing is in metres and angles are in radians. Each resistance multiplier
scales both peak traction and the work of separation. Preparation assigns
properties to neighbors while leaving them connected. A later pulse decides
which walls actually open. Supply your own constant law or function of the
shared wall as `material` to skip this step.

`materialPatterns` suggests a preparation for each sample. Swap the
preparation independently of `physicalMaterials`. For a pane or a single
fiber direction, `prepareFractureSheet` uses the reference mesh resolution
to place sites along the rays or grain. Other patterns keep the reference
cells. Use `prepareFracture` directly to compare laws on identical cells.
It returns the wall law for the mesh you supplied.

Both panes use `physicalMaterials.glass`. Pass `fracturePatterns.pane` or
`fracturePatterns.tempered` as the preparation. To isolate the effect of
tempering on the same mesh, keep the surface resistance and set
`storedEnergyDensity` to `{unit: "J/m³", value: 0}` on the latter.

Impact Lab uses a single localized pulse to illustrate these tendencies.
The cited experiments use different specimens, supports and impactors.
Their visible failure modes guide the examples. The slider measures energy
put into the model, so its readings cannot predict a real impact threshold.

| Sample | What to look for |
| --- | --- |
| Coarse stone | [Rock indentation](https://skb.se/publikation/16307/R-99-11_OCR.pdf#page=23) produces a crushed contact zone with cracks extending beyond it. Weaker small blocks near the contact allow local chips to come free. |
| Annealed glass | [Low velocity impact](https://www.nist.gov/system/files/documents/2016/09/22/glass_fractures.pdf#page=2) produces long radial cracks. Peripheral cracks can join rays in a restrained pane. Their resistance is adjustable separately. |
| Tempered glass | [Stored strain energy in tempered fragments](https://backend.orbit.dtu.dk/ws/files/170611785/Fragment_expR1.pdf) explains why a break can spread well beyond the impact. The strengthened surface resists a light hit. After rupture many small pieces can release across the pane. |
| Aluminum sheet | [Plastic deflection](https://journals.sagepub.com/doi/10.1177/0954406217726564) takes work before a tear can open. See the broad dent under a moderate hit. |
| Titanium alloy | [Impact tests of Ti–6Al–4V](https://www2.lbl.gov/ritchie/Library/PDF/PetersMSE2001.pdf) show localized indentation and possible damage near the rim. This sample resists permanent opening more than the aluminum sheet. |
| Straight-grained wood | [Wood fractures preferentially along the grain](https://research.fs.usda.gov/download/treesearch/7149.pdf#page=25). Rotate it to move the long splits and splinters with the fibers. |
| Carbon fiber laminate | [Matrix cracks and interlaminar damage](https://pmc.ncbi.nlm.nih.gov/articles/PMC6926740/) can leave a largely connected face. The model averages resistance across equal-thickness plies. It shows local weakening without resolving separate layers. |

`result.softening` describes walls still transmitting traction after
damage starts. Each carries the onset time and the fraction of the
softening work spent by the end of the pulse. Failed walls move to
`result.cracks`. A small amount of damage can leave the sheet intact.

`plasticOpening` gives the distance a bond can yield at peak traction
before softening. Its work is included in `fractureEnergy`. Each entry
in `result.yielding` carries the first yield time, final permanent opening
in metres and fraction of this allowance used. An intact sheet can retain
permanent deformation. Only a disconnected group becomes a new rigid body.

The velocity profile can also be any function of a cell centre. The solver
subtracts rigid motion and normalises the remaining kinetic energy to the
supplied joules. Apply each released part's linear impulse in N s and its
couple in N m s around its centre, rotating the linear components from the
material axes into world axes. See `example/installed-impact-lab/src/sheet.ts`.

This is an in-plane small-strain model for one pulse on a connected sheet
initially at rest. Crack paths follow the mesh. Cells move and rotate,
transmitting normal and shear forces at the middle of each wall. The
largest effective opening sets irreversible damage. The work of fully
opening a wall equals its length times thickness times fracture energy.
Refine the mesh if the peak opening exceeds the separation opening.

In prestressed stock, a through break can also release stored strain.
A front travels from a failed wall via adjacent cell centres at the
effective elastic speed √(E/ρ). Each cell apportions its volume among its
bonds by wall length. A wall opens on arrival if the shares from both
sides can pay the remaining work. Only the amount used is charged, once,
as `result.releasedJoules`. The model leaves excess strain in the pieces
and supplies no additional kick. It approximates the stronger surface
with a resistance multiplier and leaves the stress profile across the
thickness unresolved.

A pulse uses velocity Verlet on a nonincreasing time step. Before handoff,
sum the irreversible work and the cells’ translational and rotational kinetic
energy. The budget is the impact plus released strain energy. Some work
can remain in elastic strain. The solver halves the step if the sum exceeds
the budget by more than 0.1% of the impact or if irreversible work alone
exceeds the budget at all. After eight halvings an unresolved solve raises a `RangeError`. This
bounds energy creation for the returned pulse. Individual crack locations
and times still depend on the mesh and numerical resolution.

The elapsed time window limits growth. The model omits transverse bending,
bulk plastic flow, delamination and heat. A measured rigid contact impulse alone does not
supply the work of fracture.

The model draws on [Bolander and Berton’s irregular lattice approach](https://www.framcos.org/FraMCoS-5/bolander.cohesive.pdf)
and the [bilinear traction law described in NASA’s cohesive element study](https://ntrs.nasa.gov/api/citations/20070018344/downloads/20070018344.pdf).
For a different loading regime, [Vandenberghe, Vermorel and Villermaux](https://www.irphe.fr/~fragmix/publis/VVV2013.pdf)
measured the effect of transverse impact on thin sheets.

## Author a straight cut

The geometric helper `fracturePlate(stock, strike)` cuts along the local Y
axis at an interior mark. A rim mark selects the inward normal or corner
bisector. Supply `{ kind: "through", direction: [x, y] }` to choose the axis.
The seam stops at the first departure from material on either side of the
strike. A miss or local tangent returns `undefined`. A slit that cannot
separate two representable regions is rejected. Use `dividePlate(stock, from,
to)` for a separately authored full-line seam. Both operations issue a
`Division` whose parts can be passed to `mapCut` and `onCarrier`.
The division's `seams` list gives each unique directed wall a key and its
left and right region identities. The list follows the authored ray order.
See `example/impact-stock.ts` for ownership and correspondence checks.

## Edit a live value

A description can be installed more than once. Each installation gets its own
reference. Read and edit through that reference. Even worlds created with the
same scope symbol have separate memberships.

```ts
import { createWorld } from "@promptctl/candymotion";

const stage = createWorld(Symbol("stage"));
const sheet = { id: Symbol("sheet"), initial: 3 };
const installed = stage.install(sheet);
if (!installed.accepted) throw Error(installed.cause);
const width = installed.result;
const edit = stage.set(width, 5);
if (!edit.accepted) throw Error(edit.cause);
const current = stage.read(width);
if (!current.accepted || current.result !== 5) throw Error("width");
```

For structured data supply a capture function that preserves the value when
it enters or leaves the world. An immutable value may pass through unchanged.
The example in `example/membership.ts` copies a mutable width record.

An edit borrows its arguments while the proposal is being checked and
prepared. Keep them stable until the edit or advancing call returns.
Storage owners capture values only after the declaration passes membership
checks. If a later callback reuses a scratch object, pass an owned copy to
the draft. In particular, use the decision captured by `transform` directly
in the draft instead of copying it into a shared temporary.

Use `stage.withdraw(reference)` to retire an admission. Use
`stage.replace(reference, description)` to remove it and install a new one
in one revision. Only the returned reference addresses that replacement.
Even reinstalling the same description leaves old commands inactive.

A provider can use `world.admit` to supply a fresh `Location` backed by its own
storage. In `example/packed.ts` one member moves twice in a packed array.
Its original reference follows it. The provider locates the row when it reads
or publishes the value. Preparation leaves accepted data intact. Publication
and retirement must complete synchronously without failure. The remaining
rows are available in bulk without individual references.

`Location<Value, Change>` separates accepted readings from the inputs
a provider can prepare. Both `world.admit` and `edit.admit` infer these
types. When spelling out both arguments to `admit`, the second is the
complete input type. If an earlier draft used `admit<T, Command>` for
both replacement and commands, use `admit<T, T | Command>` or let the
allocator supply the types. Omit the second argument for ordinary replacement.
For example, a bridge provider accepts removal by identity and can refuse
a stale command before publication. A previously returned reading cannot
be submitted as a command. Exact continuation through this storage
contract requires a captured reading that the new location can prepare.
A provider accepting only disjoint commands cannot offer this guarantee.

Use `world.borrow(layout, select, use)` to read a packed range of scalar
values at one revision. The provider selects an array-like range from the
current layout. The consumer can read its length and call `at(index)` until
the synchronous callback returns or throws. Copy the values you need within
that callback. A saved accessor expires and the world cannot edit or advance
during this access period. The result carries the same stamp as a value read.

A provider can make another edit while preparing a change. The world checks
the target again before publishing it. During publication, a nested read or
edit is refused with `publication in progress`. This keeps a provider from
changing which member owns the row under an active write.
A provider reading live storage gets the same protection against moves
until it returns. Capturing a previously selected value can still start an
independent edit. That read reports the revision it selected.

## Connect live endpoints

`world.connect(["stand", anchor], provider)` selects the named stand and the
symbol-keyed anchor once. The returned lifetime keeps both endpoints available.
Withdraw that connection to release its uses. Another connection to the same
endpoint can still require it. The refusal reports the actual role key.

In `example/connections.ts` the same provider contract works with inherited
getters, different private caches and unrelated data that would throw if read.

A role can require a particular value. For example, use
`world.connect([{ role: "length", accepts: positive }], { length })` with
a plain function `positive(n: number)` returning `n > 0`. Each rule applies
at connection time and to later writes until that connection ends.
A method runs on its declaring requirement, so it can read its own settings.
For a function requiring no receiver, supply `positive.bind(undefined)`.
A provider's `prepare` returns `read()` for an independent view of the proposed
value and a synchronous `publish()` that installs the same value. As with a live
reading, a rule may keep its sample without gaining access to the stored data.
In `example/limits.ts` a change to the caller's copy leaves the
prepared length and the decision unchanged.

## Change several values together

Use `world.edit(edit => { edit.set(left, 4); edit.set(right, 5); })` to change
both endpoints at one revision. A duplicate assignment or refused value
leaves the whole group unchanged. In `example/edits.ts` the second provider
prepares its change while the previous pair is still readable.

An edit can install both ends of a spring and its connection in the same
revision. Each local name belongs to the current edit. Return the names
whose live bindings the application needs, in order.

```ts
import { createWorld } from "@promptctl/candymotion";

const world = createWorld(Symbol("stage"));
const point = { id: Symbol("anchor"), initial: 4 };
const pair = world.edit(edit => {
  const left = edit.install(point);
  const right = edit.install(point);
  const spring = edit.connect(["left", "right"], { left, right });
  return [left, right, spring] as const;
});
if (!pair.accepted) throw Error(pair.cause);
const [left, right, spring] = pair.result;
if (world.withdraw(left).accepted) throw Error("lost the spring");
```

See `example/assembly.ts` for a separate grip, a refused connection and a
provider that moves a row during an edit.

To replace a connected group, withdraw the old connection, replace the
endpoints and connect the replacements in one edit. The order of withdrawal
relative to the other declarations does not change which rules survive.
In `example/replace.ts` a second connection still enforces a positive length
after the first connection releases its upper limit.

Use `edit.admit(allocate)` for a location that owns resources. If allocation
throws, the provider releases its partial acquisition before throwing. The
rejection identifies the provider and preserves its error. The world retires
completed acquisitions in reverse order if the proposal fails. See
`example/resources.ts` for two failure points and a successful retry.

A location can supply `retain()` to capture the current reading for comparison
after an override. Return a function that supplies an independent copy or
the same immutable reading on every call, even after a later publication.
The built-in stores use their existing capture policy. A location with
exact continuation can use its copy operation for the same purpose.
Without either policy, select the needed data before publication. A scalar
selection survives retry. A single-use structured selection may require
recomputing the reader.

A prepared write that owns temporary resources can supply a synchronous
`discard()`. Rejection discards the prepared change and keeps the location.
Acceptance calls `publish()` once on a surviving destination. When a solver
supplies a final value to a collector that retires the donor in that same
interval, the collector sees the prepared value. The world discards that
preparation and retires the old storage directly. Publication and cleanup
must complete without failure.

## Reserve a destination

`world.slot(description)` installs a location with capacity for one claim.
Use `world.connect(["piece", claim("target")], { piece, target })` to reserve
it. A plain role reads a target without reserving it. The application supplies
the matches. `example/claims.ts` swaps two pairs atomically, moves a target
without moving its piece and removes a target while keeping the piece.

`world.claimAt(target)` observes the accepted choice at this revision.
Its result is `undefined` for a vacant slot. Otherwise it names the owner
and its declared endpoint roles, identities and exclusivity. These detached
records require no value reads. See `example/policy.ts` for a policy that
uses only the lookup and candidate identities.

The author in `example/assignment.ts` claims capacity at both ends. It
keeps 150 existing pairs among 200 pieces and 175 seats, then fills the
remaining seats in a chosen key order. A second reader reconstructs the
accepted pairs from the current rosters and `claimAt`, including after a
repack, swap and exact continuation through fresh world references. Try
[Glasswing · Assign pieces](https://promptctl.github.io/cc-candybar/main/studies/glasswing/assignment.html)
to fill the vacancies, move the packed rows and restore the swapped layout.

Call `world.dispose()` to end remaining connections, retire the world's
locations and end live access. Detached readings remain usable. In
`example/dispose.ts` the provider releases its shared resource only after
both worlds have given back their locations.

## Use one calculation directly and in a world

`bind` resolves just the listed roles at installation. The final function
builds the operation's input from their readings, in declaration order.
`evaluate` returns the result with its revision and leaves the world unchanged.

```ts
import { createWorld, type Operation } from "@promptctl/candymotion";

const twice: Operation<number, number> = n => n * 2;
const world = createWorld(Symbol());
const created = world.edit(edit => {
  const width = edit.install({id: Symbol(), initial: 3});
  return [edit.bind(twice, ["width"], {width, label:"panel"}, n=>n)] as const;
});
if (!created.accepted) throw Error(created.cause);
const [query] = created.result;
const reading = world.evaluate(query);
if (!reading.accepted || reading.result !== 6 || twice(3) !== 6) throw Error("width");
```

Only the selected width must stay available until withdrawal of the query.
In `example/query.ts`, changing a label leaves the operation alone. A second
calculation samples a fade at supplied presentation times in either order.

For a calculation with multiple inputs, the world selects every reading at
one revision before calling your capture functions or projection. In
`example/area.ts`, a capture changes a 3 × 4 panel to 8 × 9. That evaluation
still returns 12. The next returns 72.

`example/coverage.ts` supplies face areas and a mask from separate providers.
Each exposes one view over its own buffer. The projection selects both views
for the same face domain. The operation sums the area at covered positions
without installing the individual faces.

In `example/pressure.ts` one operation uses an area and the incident intensity
from the same accepted revision. A plate supplies projected area directly.
A flake population supplies it from the selected row's area and orientation.
The result retains the point of application in the world frame.

## Address grains across storage changes

Use `world.admit(grains(scope))` for one population. Reusing the allocator
gives each admission its own lifetimes. Emit a batch with
`{kind: "emit", grains: [{number: 7, at: {frame: "world", x: 3, y: 2}}]}`.
The coordinates are metres. Look up the issued ID once with
`frame.member(7)`. Use that ID with `frame.get(id)` or
`{kind: "retire", id}`. Reusing number 7 issues a new ID.
`frame.visit((id, x, y) => ...)` traverses the current records in storage
order. The visit supplies primitive values. A selected point or a retained
frame stays readable after retirement.

The default storage packs coordinates into blocks of 32 pairs of doubles.
Snapshots share unchanged blocks and the slot index. A sparse edit copies
the affected blocks. Changing membership also copies the indexes. Supply an empty
`GrainRows` template for a different layout. Its `copy()` must give the owner
independently writable data. Complete `visit`, `put` and `remove` synchronously
and return no value. Bulk traversal checks every current number once using a
temporary set. Sparse flight looks up only moving rows. A lookup returns
coordinates for the requested number. A provider may reuse the optional second argument of `get` to
return a pair without allocating a record. The provider addresses rows by local number and
owns compaction. `example/grains.ts` admits both layouts in one world and
removes their emitter.

`example/wind.ts` binds the same drag operation to a dust particle and an
ember by its live ID. It tracks that ember through compaction. Once the
ember leaves, its binding gives no impulse, even if the next ember starts
at the same point under the same number. An air reading that matches
the ember's speed gives a measured zero impulse.

For a timed population, submit a world displacement in metres. The local
number selects the initial grain. Keep the issued ID across edits.

```ts
import { createTimedWorld, population, captureDisplacement } from "@promptctl/candymotion"

const w = createTimedWorld(Symbol(), { unit: "simulation ms", value: 10 })
const dust = Symbol("dust")
const setup = w.edit(d => population(d, dust))
if (!setup.accepted) throw Error(setup.cause)
const [cloud, port] = setup.result
const emit = w.set(cloud, {
  kind: "emit", grains: [{number: 7, at: {frame: "world", x: 3, y: 2}}]
})
if (!emit.accepted) throw Error(emit.cause)
const before = w.read(cloud)
if (!before.accepted) throw Error(before.cause)
const id = before.result.member(7)!
const move = w.edit(d => d.submit(
  port, "shift", {id, frame: "world", dx: 2, dy: 0}, captureDisplacement
))
if (!move.accepted) throw Error(move.cause)
const paid = w.time.advance(1)
const after = w.read(cloud)
if (!paid.accepted || paid.transfers.length !== 1 ||
    !after.accepted || after.result.get(id)?.x !== 5) throw Error("missing shift")
w.dispose()
```

One grain accepts one requested displacement per interval. A second direct
request or a withdrawal of that target refuses before changing the inbox.
Other grains can leave. The receiver resolves the lifetime again on delivery.
`example/grain-move.ts` compacts twice, grows the array and retries a refused
interval. `example/grain-cost.ts` counts the actual coordinate reads, writes,
moves and buffer allocations in a separate process. It excludes JavaScript
indexes, object headers and runtime overhead.

## Fly grains independently

Use `flight` to give the population an integration rule. A grain starts
with its own position in world metres and velocity in metres per second.
The rule receives elapsed simulation seconds. Under constant acceleration
the mean of the starting and ending velocities gives the interval's exact
displacement. A grain at rest under gravity still needs flight.

```ts
import { ballistic, createTimedWorld, flight } from "@promptctl/candymotion"

const w = createTimedWorld(Symbol(), { unit: "simulation ms", value: 250 })
const gravity = ballistic({
  frame: "world", x: {unit: "m/s²", value: 0}, y: {unit: "m/s²", value: -2}
})
const installed = w.edit(d => flight(d, Symbol("sparks"), gravity))
if (!installed.accepted) throw Error(installed.cause)
const [sparks] = installed.result
const lit = w.set(sparks, {kind: "emit", grains: [{
  number: 3, at: {frame: "world", x: 0, y: 0},
  velocity: {frame: "world", xPerSecond: 3, yPerSecond: 0}
}]})
if (!lit.accepted) throw Error(lit.cause)
const start = w.read(sparks)
if (!start.accepted) throw Error(start.cause)
const id = start.result.member(3)!
const paid = w.time.advance(4)
const end = w.read(sparks)
if (!paid.accepted || !end.accepted || end.result.get(id)?.x !== 3 ||
    end.result.get(id)?.y !== -1 || end.result.velocity(id)?.yPerSecond !== -2)
  throw Error("unexpected flight")
w.dispose()
```

A custom `FlightLaw` sets `accelerates` if its rule can move a stationary
grain. Otherwise the owner visits only grains with nonzero velocity.
Its synchronous `sample(seconds, x, y, vx, vy)` returns the next
`{x, y, vx, vy}` in world axes. The row may be reused on the next call.
Keep the rule repeatable for the same arguments. The owner captures the
method at admission and copies each result before sampling another grain.
A refusal leaves the last accepted frame and its velocities intact.
`example/grain-flight.ts` exercises different step sizes, storage layouts,
independent stops and a rejected step followed by a retry.

For a clocked birth, take the second result of `flight` as the receiving
port. Send a `Launch` with `draft.contribute` and `captureLaunch`. The
population advances existing rows, then adds the newborn at the end of that
interval. The first flight begins on the next interval. In
`example/rapier-launch.ts` a scheduled input arms the emitter at tick 3.
Its contribution reads the spinning mark's current pose at tick 4, inherits
`pointVelocity` there and adds a kick in world axes. The emitter can then
leave without changing the flight. A direct queued launch reserves its local
number until delivery. See `example/grain-arrival.ts` for competing senders.

For a point and count, use `emitter(w)`. Its `emit(at, count)` queues a
one-shot burst and returns a lifetime that can cancel it before publication.
Zero returns `undefined` and adds no work. Counts must be nonnegative whole
safe integers. The default launches form a 60° fan about world +Y at 2 m/s;
the new flight uses acceleration (0, −10) m/s². A single grain travels along
+Y. Give `emit` a world `Velocity` to launch all grains with that velocity.
For an adjustable fan, call `spray(at, count, pattern)` with a `Spray<"world">`
with `aim: "world"`,
`speed` in m/s, a `direction` bearing and `halfAngle` in radians from 0 to π.
The first and last requested grains lie at the two limits; a single grain
points along the bearing. A zero half angle gives parallel travel. Instead of
`direction` and `halfAngle`, supply `directions`, a nonempty sequence of
bearings that repeats in requested order. Bearings are normalized and copied
when the request is installed. `sprayStream(at, rate, pattern)` uses the same rule
for each birth batch, including after a rate change. See
`example/shaped-spray.ts` for an allocated and retried fan and a changing stream.
For a moving body, call `mountedEmitter(w, sparks.grains, assemblyState, bodyId)`
from the Rapier entry. Its `spray(mark, count, pattern)` and
`sprayStream(mark, rate, pattern)` take a point in that body's local frame.
At each birth the solved pose places the mark, and the grain inherits the
velocity of that point, including rotation about the current mass centre.
An `aim: "local"` pattern turns with the body; `aim: "world"` keeps its world
direction. A removed or replaced body cancels future launches. Existing grains
continue in their flight. See `example/rapier-mounted-spray.ts` for rotation,
translation, a moving mass centre, cancellation and retry.
The pending handle ends when the burst is accepted. A decorative spark expires
after 1000 simulation ms, measured from its birth at the accepted interval end.
Expiry rounds up to the first grid end at or after that duration. Read its grain ID from
`sparks.grains.state` and retire it with
`w.set(sparks.grains.state, { kind: "retire", id })`. Default gravity keeps the
flight awake while sparks move. A stationary spark keeps only its expiry wake.

To share a flight, pass the result of `w.edit(d => flight(d, scope, law))` or
`acceleratedFlight` to `emitter(w, installation)`. The first two results
identify the state and its launch receiver. The emitter verifies they belong
to the same live flight and retains that pair. The flight keeps its own law.
Pass `{ lifetime: { unit: "simulation ms", value: 250 } }` as the third
argument to choose another duration, or `{ lifetime: "manual" }` to keep
sparks until explicit retirement. Fixed and mounted launches from the same
`sparks.grains` binding share that lifetime. Direct numbered launches remain
manual; stock retirement belongs to the stock owner. See
`example/grain-age.ts` for deadlines, refusal, reuse and sleeping work.
It reserves numbered arrivals before allocating burst
numbers in request order. New grains start at the end of the accepting
interval, and a refused interval allocates no lasting identities. See
`example/grain-burst.ts` for cancellation, retry and the measured flight.

To bound a producer, bind it with `{ lifetime: "manual", limit: 3 }` (or a
simulation duration). Its `setLimit(2)` changes future admissions without
retiring survivors. `read()` returns the accepted `live` count and cumulative
`served` and `unserved` counts as big integers. Fixed and mounted requests and
streams from that binding share the limit; another binding has its own budget.
Expiry happens before admission at the same boundary. Missed requests are
reported once and never replayed. A refused interval changes neither lives nor
counts. See `example/grain-budget.ts` and `example/rapier-mounted-spray.ts`.

For a breaking plate, call `sprayOnBreak(world, sparks.grains, parts, id)` from
the Rapier entry before the break. The next accepted interval births a default
spray along the fresh seams, carrying the solved plate's point velocity.
Releasing already disconnected pieces finishes the source without a burst.
Pass a count and a world spray to choose the launch distribution. A refused birth
retries the captured location; a subscription made after the break does not
replay it. See `example/rapier-fracture-spray.ts`.

Use `const stream = sparks.stream(at, { unit: "1/s", value: 25 })` for a
steady source. Check the outcome and call `stream.result.setRate(...)` after
acceptance to change its rate. The fraction of a birth already earned carries
over; a zero rate pauses emission with that fraction intact. `stop()` removes
the source and its wake, leaving existing grains alive. A new stream starts
with no credit. The source captures the world point on admission.

Births occur at the end of an accepted simulation interval. A refused interval
spends no credit; retry the owed time with `time.elapse({unit: "host ms", value: 0})`.
An exact world checkpoint currently reports `continuation unavailable` while a
stream is installed. See `example/steady-emitter.ts` for rate changes, sparse
wakes, playback, cancellation and retry with a custom flight store.

## Find neighbors in a single reading

Build `const index = neighbors(b)` over a grain frame or a `Positions`
provider that visits each symbol once with its world coordinates in metres.
Finish the visit synchronously and return no value. The query checks for
duplicate identities in each input. Consume the pairs as a proposal and
discard the result if the provider or the callback fails.
Use `index.between(a, {unit: "m", value: 1}, (i, j) => ...)` for distinct
identities less than a metre apart. The first ID comes from A. For a
symmetric rule inside B use `index.within(radius, (i, j) => ...)` once.
Pair order follows the search. A symmetric rule must give the same physical
result when its arguments swap.

The index captures B's positions and IDs. Build a new index when B changes.
Use both readings from the same accepted instant. The search includes
coincident distinct points and excludes the exact radius. See
`example/grain-neighbors.ts` for the exhaustive comparison and
`example/grain-search.ts` for construction, local queries and a full scan.

## Run the Lantern Relay press

Open [Lantern Relay · Live press](https://promptctl.github.io/cc-candybar/main/studies/lantern/press.html)
from the public study guide. The press compares one continuous machine with
three release histories. Run through a refused catch and retry, change playback
rate or detach the view while the physical clock keeps going. A missed stencil
goes to the collector. The recorded runs are available in the same study.

In this checkout, `npm --prefix packages/motion-v2 run lantern` builds and runs
the independent author and generates the comparison data. `npm --prefix
packages/motion-v2 run lantern:live` serves the study at `127.0.0.1:4175`.
The clean package test runs the same installed study using the public exports
and pinned Rapier fork. Its authored source is in `example/installed-lantern`.

## Hand off moving stock to grains

Use `assemblyWithStock` from the Rapier entry and `stockedFlight` from the
root to bind a moving donor to an installed grain population. Give
`offerStockToGrains` the world, the two inlets and their accepted readings,
two grain numbers, a local axis, and the contribution declarations for the
two offers. The point grains share the measured
mass equally. Their separation comes from the donor's central inertia.
Each is placed at its own solved material point and inherits that point's
velocity. The distribution requires its stored offsets and rotational
velocity components to retain the native mass precision. The ordinary
launch and paired impulse inlets remain available
on the same flight owner.

Route both offers to the stock credit inlet during the interval that
solved the donor. The allocation commits only when both exact births
arrive. An ordinary launch using one of the chosen numbers supplies no
stock receipt. The accepted allocation names the donor lifetime and both
issued grains. Existing grains advance during the handoff. The newborns
first move in the next interval. Call the returned `withdraw(d)` inside
an edit to remove the temporary handoff and its contribution declarations
together. The allocation remains available through the returned record.

`example/rapier-lantern-grains-proof.ts` checks the material totals and
compares a clean handoff with zero-time recovery from incomplete offers.
`example/rapier-lantern-grains-pulse.ts` checks the resulting mass through
an actual pair impulse, after packed storage relocates the target.

## Exchange momentum before flight

Give `flight(d, scope, law, rows, {unit: "kg", value: 2})` a mass per
grain. Use `undefined` for the default rows. Its three results are the
reading, the launch input and the transfer endpoint. The two input handles
address the **same** owner. Withdrawing it ends both uses. Only a two-ended
transfer can use the impulse endpoint. Each received
`GrainImpulse` supplies world X and Y in N s and the two live IDs.
The `from` grain loses that vector and the `to` grain gains it.
Each owner sums its own impulses before any flight, then admits births.
When an input handle differs from its owner, the receipt keeps the
selected handles in `from` and `to` and the owning identities in
`receivers`. The owner identities match the work listed by `inspect()`.

In `example/grain-pulses.ts` the pulse rule selects both accepted
readings. After 100 ms a 1 kg grain at 0 m has moved to 0.06 m and its
2 kg partner from 0.5 m to 0.47 m. A new partner arrives at −0.5 m
in the same interval. Only the next pulse includes it. See
`example/grain-pair-cost.ts` for observed batches, steps and position
block copies as the resting population doubles. A single owner that
solves all members can instead report the resulting exchanges directly,
as in `example/grain-solved.ts`.

## Interact with neighboring grains

Use `interactingFlight(d, scope, law, { mass, interaction })` to apply a
pair rule within one population. `mass` is a positive kg quantity or a
function that measures each captured launch once. The four results are the
state, launch input, acceleration input and paired impulse endpoint.
`separation({unit: "m", value: 0.75}, {unit: "N s", value: 0.6})`
supplies a radial rule. Coincident grains have no radial direction, and the
range excludes its boundary.

For independently owned populations, omit the local rule and call
`interact(d, firstFlight, secondFlight, rule)` in an edit. Each argument is
the complete tuple returned by `interactingFlight` or a massive
`acceleratedFlight`. A custom `GrainInteraction` receives two immutable
samples and the fixed simulation step; it returns the world impulse on the
second grain, or `undefined` for no exchange. The first receives its negative.
All pairs use the accepted start of the interval, and each flight integrates
its combined inputs once. Withdrawing a link ends its contribution and wakes
the connected survivors for their next step.

`example/grain-interaction.ts` exercises both routes and cancellation.
`example/grain-interaction-scheduling.ts` covers changing membership, rejected
intervals, and sparse and dense populations; `example/grain-interaction-contract.ts`
checks the public types and captured values.

### Add cohesion to a flight

Call `cohesion(world, flight, options)` to install a spring on a massive
flight. The returned `stop()` removes the spring while the grains continue
moving. To couple two independently owned flights, use
`interact(d, firstFlight, secondFlight, cohesion(options))` and withdraw the
returned link to release it.

The defaults are spacing 1 m, reach 2 m, pull and push 4 N/m, and radial
damping 2 N s/m. Set `spacing`, `reach`, `pull`, `push` and `damping` with
their corresponding quantities. Set `pull` or `push` to zero for repulsion
or attraction only. The spring acts strictly inside reach; at coincidence
the ordered pair uses the positive x axis. Tangential velocity is unchanged
by damping.

For each pair, let `n` point from the first grain to the second, `d` be their
distance, and `s = (v₂ − v₁) · n` be their radial separation speed. The force
on the second grain is `−n × ((d − spacing) × k + damping × s)`, where `k`
is `push` below the spacing and `pull` at or above it. When only one direction
is enabled, the complete scalar force is clamped to that direction after
damping. At coincidence the lower numbered grain is first for a local pair;
the declared first flight is first for a link.

The solver samples at the start of the fixed interval and applies the impulse
`force × h` once before the flight drifts. Disc contact, when active, resolves
the resulting motion during that same interval. For example, with 1 kg grains
at `(0, 0)` and `(1.5, 0)`, the default spring and a 100 ms step give the first
grain `+0.2 N s` and the second `−0.2 N s`.

Each fixed step checks the combined spring load on each grain, including
zero force pairs. With step duration `h` in seconds, the sum of
`h² × stiffness + 2h × damping` must not exceed the grain's mass in kg;
stiffness is the larger of pull and push for each pair. This conservative
screen includes local and linked springs. If it refuses an interval, stop or
withdraw a spring, then retry the owed time with
`world.time.elapse({unit: "host ms", value: 0})`. The screen is not a guarantee
of stability for arbitrary nonlinear motion. See `example/cohesion.ts` for
the local and linked controls, including refusal and recovery.

## Collide moving discs

Give a massive flight a `ballistic` law and call
`discs(w, flight, { radius: {unit: "m", value: 0.125}, restitution: 0.5 })`.
Here `flight` is the tuple returned by `interactingFlight` or a massive
`acceleratedFlight`. The radius is shared by all its grains; restitution ranges
from 0 to 1. The returned `stop()` disables contact. For two independently owned
populations, use `discFlights` with a scope, ballistic law and mass for each
flight. Its result exposes `first`, `second` and `set(options)`; passing
`undefined` to `set` disables the shared contact. `setDiscContact` can change
the same policy using the two flight tuples. Flight and launch inputs continue
to work while contact is off.

Start-of-interval impulses and accelerations enter the motion before the
contact search. The solver sweeps the ballistic paths to the first encounter,
then drifts through the remaining time. At simultaneous contacts it first
projects the incoming velocities onto the common compression constraints,
applies restitution to that change, and projects again to prevent closing
contacts. Reports distinguish `impact` and `support` impulses. Resting contacts
can support a fixed normal under acceleration; a sustained contact whose normal
must rotate is refused. Custom flight laws are not supported by this solver.

A refused interval retains its work. For paired contact, turn it off with
`set(undefined)` or `setDiscContact(w, first, second, undefined)`, then retry
the owed time with `w.time.elapse({unit: "host ms", value: 0})`. You can also
correct the inputs before retrying. Re-enabling contact requires nonoverlapping
discs. For a burst at one point, contact admits at most one disc there when
the site is clear at birth; a request for 12 can therefore report one served
and eleven unserved. Missed births do not accumulate. See
`example/disc-contact.ts` for both routes, simultaneous impacts, support,
refusal and recovery, and occupied burst sites.

## Propose inputs to a receiver

`propose` gives a nonempty batch of compatible inputs to the receiver's
operation. In `example/contributions.ts` a plate keeps each load with its
point of application. The air model sums compatible impulse reactions.
The same receiver can take a supplied load or the result of the pressure
calculation. Sampling this proposal leaves momentum unchanged.

## Change a selection

Use `edit.patch(quantity, selection, value)` to change a range in a shared
quantity. The provider identifies logical elements from `start` (inclusive)
to `end` (exclusive). Their storage slots can move. A patch supplies
`replace(whole, value)` to return a new whole that changes only its range.
Keep the selection stable during use. Treat borrowed data as immutable.

Overlapping writes to the same quantity fail together. Disjoint patches
prepare one complete value. If a different edit publishes a change to that
quantity during preparation the older patch fails, leaving the other edit
intact. See `example/windows.ts` for compaction and independent columns.

## Calculate one result from another

In `world.edit`, use `draft.derive(output, operation, roles, sources, project)`.
Choose `accepted(x)` for the value before the round and `current(x)` for the
result prepared by its producer. A current input requires a producer for the
requested quantity. Several disjoint `portion(quantity, segment)` outputs can
share storage without becoming a single producer for the whole quantity.
For a whole structured result use `whole(quantity, same)`. Compare everything
that requires the writer to recalculate after an outside edit. Each reader
compares its own selection. For example, changing a resting pin’s future
destination updates a current reader of that choice while the plate stays
asleep. A pending `compare` waits for the writer's turn. If any other input
or contribution wakes that writer, the comparison uses its result. For
example, a split can consume a pin choice in the very interval it is made.
A reader of the remaining choice then sees no change. Scalar destinations
can be given directly.
A segment supplies `read` as well as `replace` so an outside edit only
wakes the writer when its output changes. For a structured segment pass
its comparison as a third argument. A one-off `draft.patch` still needs
only the range and replacement operation.

Call `world.calculate()` to publish a round. In `example/round.ts`, adding
one to 2 and doubling the current result gives 6. Doubling the accepted input
gives 4 in that same round. Reversing installation order preserves both
answers. A failed operation or rejected destination leaves the round
unpublished. Independent edits survive. An edit that invalidates the graph
or selected data makes the round stale. Retry against the new inputs.

## Choose which changes matter

Use `accepted(panel, p => p.width)` to depend on width. Changing paint on
that panel leaves the physical calculation idle. Scalars use `Object.is`.
For a structured reading, supply the selection and its domain comparison,
for example `current(size, s => s, (a, b) => a.width === b.width && a.height === b.height)`.
Only ignore a difference that leaves the operation's result unchanged.
The provider independently controls whether it copies or lends immutable
data. A retained copy belongs to its reader.

`world.needsCalculation` reports pending calculations. New calculations
run once. A changed current result reaches its readers in the same round.
A changed accepted input requests the following round. An idle call to
`calculate()` leaves the revision unchanged. See `example/change.ts` for
a calculation with both timings and `example/joint.ts` for publishing a
single solution to multiple destinations with `draft.solve`.

## Advance a solver

In a timed edit use `draft.evolve(outputs, rule, roles, sources, project)`.
Each installation has its own history. A rule supplies `initial`, a capture
function for structured history, and `evolve(previous, input, interval)`.
It may check the step with `supports` before installation. The interval
gives the start and end ticks and the shared duration. A solver can choose
its own subdivisions inside that interval. See `example/integration.ts`.

Return the next history, one fixed tuple of outputs and the work still
needed. A need such as `{ kind: "advance", cause: "moving" }` requests
another interval. Direct `calculate()` runs pure work only. A current
reader downstream of a solver waits for simulation time. In
`example/coupled.ts` refusing either output keeps both values, history
and time together at the last successful interval.

A solver that loses its numerical state must return
`{ kind: "lost state", error }`. The advance report and `world.fault` identify
the solver, cause, tick and last complete revision. Live reads and further
work stop. Retained readings and the completed part of the call stay valid.
Dispose the world and use a fresh one. See `example/fault.ts`.

For a recoverable refusal, throw from the operation and leave accepted
state intact. A solver must stage its work or be able to recover it when a
later consumer rejects the interval.

## Submit a physical input

Use `draft.receive(outputs, receiver, rule)` for an evolution that accepts
contributions. The receiver combines a nonempty batch once per attempt.
On an interval without a batch the rule gets `undefined`. The receiver
owns the physical meaning of the input, including its units.

An integration can also depend on ordinary readings. In
`example/damping.ts` the same participant takes a changing coefficient
and a batch of impulses. Supply the roles, inputs and projection before
the evolution. The projection receives the reduced batch or `undefined`
followed by the selected readings. Changing a coefficient on its own
wakes the integration with no impulse.

Use `draft.submit(body, "strike", impulse, copy)` for the next interval.
Structured amounts require a capture policy. Submission is pending until
acceptance. A refused attempt preserves the amount for retry. Withdrawing
the receiver cancels any unspent submissions. The advancing call's
`transfers` identify each accepted input and its interval.
See `example/submit.ts` for continuing motion after a one-time input.

Use `draft.contribute(body, supply, operation, roles, inputs, project, copy)`
to send the operation's result to that same receiver during an interval.
The supply names the source and decides what the amount means. Return
`"once"` to send it this interval, `"repeat"` to send it and request the
next interval, or `"wait"` to send nothing. Return `"finish"` to send the
batch and withdraw the sender when the interval is accepted. A refused
interval retains the sender and its input for retry. A changed input wakes a waiting
sender. The receiver can keep evolving independently. In `example/forces.ts`
two opposite loads turn the plate, a lamp switches off and a separate
zero-valued measurement is delivered once.

For a two-way transfer give `draft.transfer` the pair `{ from, to }`.
Both receivers consume `Flow<Q>`. They see separate views of one amount
with directions `"debit"` and `"credit"`. If either refuses, the whole
interval remains unspent. The transfer record identifies both ends.
For both contributions and transfers, the projection gets the actual
interval after its declared readings. It can return `skipContribution` when
a required sample is absent or an emission is not due. This skips the
operation and the supply decision until an input changes. If a measurement
returns zero, the supply decides whether to deliver it. `example/exchange.ts`
shows both cases with the same receivers.
Return `finishContribution` to retire the sender without a delivery or a
transfer record when its source has ended.
In `example/exchange.ts` drag samples air at the interval start and uses
its duration. A prescribed wind needs only the one-way form.

A `TransferEnd<W, Q>` accepts its side of the pair. An ordinary
`Receiving<W, Flow<Q>>` also permits single submissions. A mixed
receiver can supply `validateExternal` to check its one-sided data
before accepting a submission or delivering a contribution. The declared route supplies the direction for
paired amounts. See `example/grain-reaction.ts` for a one-sided
credit refused by the grain owner.

Use `draft.transferEach` with the same arguments when one operation
produces an iterable of amounts for the two owners. Each amount has its
own decision, capture and transfer record. A repeat requests another
evaluation of the operation. Empty output requests no further work.
If any amount returns `"finish"`, the sender withdraws after the whole batch
is accepted, even if another amount requested `"repeat"`. A `"wait"` amount
is omitted from that batch.
An exception partway through refuses the whole interval. In
`example/exchange-batch.ts` a dispenser reuses a row for separate
cyan and yellow doses. Ordinary `transfer` sends one premixed tuple.

## Sample a source on a moving support

`directionalSource` captures a point and bearing in world metres or in
the named body's local frame. `mountedSource` places the point and turns
the bearing using one supplied pose. It consumes only the pose's
identity, position and angle. `cone` tests a world probe against a strict
cosine cutoff. A downstream law can use `unitBearing` when it needs a
unit vector from the source.

`sampleField` takes a world point and an explicit simulation tick.
An author storing that tick can use `captureTick` to keep its unit and
reject invalid times at admission.
`example/timed-source.ts` schedules a source change with the simulation
clock. `example/rapier-source.ts` reads a moving arm at the accepted start
and solved end of an interval. A refused solve leaves the previous
reading available for observation. The same `Field` contract serves
irradiance in `example/sunshine.ts` and speed in `example/drag.ts`.

## Place a vector field

`placedVectorField` gives a local law the requested point in its named
frame and the simulation tick. Positions are in metres. The reported
vector turns into world axes and keeps its unit. A field can supply a
zero vector or leave a sample absent.

```ts
import { placedVectorField, sampleField } from "@promptctl/candymotion";

const coil = Symbol("coil metres");
const field = placedVectorField(
  { frame: coil, origin: { frame: "world", x: 0, y: 0 }, angle: 0 },
  "T",
  ({ frame, x, y }) => ({
    frame,
    x: { unit: "T", value: 0.2 + 0.4 * x },
    y: { unit: "T", value: -0.4 * y },
  }),
);
const flux = sampleField(
  field,
  { frame: "world", x: 0.5, y: 0 },
  { unit: "simulation tick", value: 7 },
);
```

`example/magnetic-field.ts` compares a fixed probe and a travelling
probe, then measures an independent uniform field with the same meter.
`example/magnetic-probes.ts` binds readings to 200 live probes before
their storage moves. `example/magnetic-field-proof.ts` exercises the
installed readers with interleaved and borrowed column layouts. At the
bench, translate the coil and traveller together, turn the apparatus,
or compare the bound probes before and after repacking.
[Glasswing · Magnetic field](https://promptctl.github.io/cc-candybar/main/studies/glasswing/magnetic-field.html)

## Compare fixed and induced magnetic moments

`fixedMoment` takes a signed moment in A·m² and returns a force law for
an axial field derivative in T/m. A derivative provider supplies the
point and simulation-time measurement. The law returns signed newtons.

```ts
import { fixedMoment } from "@promptctl/candymotion";

const pull = fixedMoment({ unit: "A·m²", value: 5 });
const force = pull({ unit: "T/m", value: -0.4 });
```

`example/magnetic-moment.ts` binds the same force meter to a standalone
derivative provider. `example/rapier-magnetic-materials-proof.ts`
compares actual ±2 N centre forces with equal start impulses on a 2 kg
body. The continuous force reaches the same speed with a different
displacement. A bias edit beside a settled fixed moment leaves its
selected derivative and physical work alone.

`inducedMoment` takes a susceptibility in A·m²/T. The returned operation
uses the signed axial flux in T and derivative in T/m at the same point
and simulation instant. It returns signed newtons.

```ts
import { inducedMoment } from "@promptctl/candymotion";

const pull = inducedMoment({ unit: "A·m²/T", value: 12.5 });
const force = pull({ unit: "T", value: -0.4 }, { unit: "T/m", value: -0.4 });
```

`example/magnetic-induced.ts` runs the material law with independent field
providers. `example/rapier-induced-materials-proof.ts` tests the actual
signed loads, an inert bead, and a refused solve retried with a changed
bias. Run the installed examples and proofs from the repository root
with `npm --prefix packages/motion-v2 test`.

## Drive a coil at physical boundaries

`example/rapier-coil-schedule.ts` installs a fixed magnet, a field probe
and individually cancellable drive changes. The probe observes accepted
current at each scheduled boundary. The fixed law uses its derivative
at the start of the next physical interval.

`example/rapier-coil-schedule-proof.ts` compares an hour of quiet time,
playback changes, cancellation and the recovery of an owed interval.
`example/coil-schedule-proof.ts` applies the same appointments to two
passive probes with independent reversal lifetimes.

The native proof also holds a uniform .4 T field with zero gradient
across an hour of idle time. Changing the gradient starts a sustained
force. The sender requires its selected body to stay live until the grouped
retirement. Retiring the receiving assembly cancels its pending host timer,
and the independent field meter continues to publish readings.
Run the installed proof with `npm --prefix packages/motion-v2 test`.

## Measure a lamp at a world point

`incidentLight` samples one spectral band. A point carries intensity in W/sr.
A strip declares two or more named apertures, each with its own share of
that intensity. A distant parallel beam takes its direction of travel
and normal irradiance in W/m².

```ts
import {
  bearingCosine, incidentLight, projectIrradiance, sampleField,
} from "@promptctl/candymotion";

const sun = incidentLight({
  kind: "parallel", id: Symbol("daylight"), direction: [1, 0],
  normal: { unit: "W/m²", value: 8 },
});
const reading = sampleField(sun, { frame: "world", x: 1, y: 0 },
  { unit: "simulation tick", value: 5 });
const meter = reading.paths.reduce((sum, path) => {
  const cosine = bearingCosine([-1, 0], path.towardSource);
  return sum + projectIrradiance(path.normal, cosine).value;
}, 0);
if (meter !== 8) throw Error("unexpected meter reading");
```

The reading keeps its source, world point and tick. Each finite path
retains its origin and aperture identity. For a point, the aperture is
the source itself. Sampling at an aperture's own origin is singular.
The bearing points back toward the source. `projectIrradiance` gives
the power per unit area on the meter, zero on the back. A coated receiver passes the
original normal irradiance and signed cosine to `reflectAt`, which applies
the projection once. `example/incident-light.ts` turns a meter to isolate
each end of a strip and repeats the readings with packed storage.

## Mask the ends of a strip independently

The [shutter](example/shutter.ts) tests each path's emission cone and
checks the segment between its aperture and the receiver for opaque material.
A parallel path has no aperture. For a square work area centred on the
receiver, `rayToSquare(at, towardSource, halfWidth)` locates the upstream
boundary along the original bearing. Give the half-width in metres and
keep the original irradiance of the parallel path.

The [strip meter](example/strip-meter.ts) receives 4.096 W/m² through an
open shutter. Covering either end gives 2.048 W/m². The alignment gauge
identifies which aperture still reaches it without needing the meter's
surface normal. An obstruction behind the meter leaves both ends visible.
Apply `sumIrradiance` to the projected contributions in one band.
It preserves small contributions alongside a bright one when the
provider changes the order of its rows.

## Measure light through a moving filter

The [glass meter](example/glass-meter.ts) uses the measured interior spans
of each placed pane. Multiply each length by its own metres per drawing
unit. When another filter sits in a hole, `orderAlong(from, to)` compares
the world entry points in the direction of travel. Keep the caster and
the rim on each crossing. Give each caster its own optical material when
placing it. The [band reader](example/filter-bands.ts) copies coefficients
by identity even when a provider reuses one packed row. Apply `transmit`
in each band before projecting the beam onto the receiving face.

The two 1 cm strips of the punched pane take (8, 8, 8) W/m² to (8, 4, 2)
and then (8, 2, .5). Hiding a brass blade in one camera leaves the meter
dark. Removing it from the optical path restores the filtered reading.

## Follow reflected light on moving ink

Pass a material normal, the coating's relative index and the received
beams for **one band** to `reflectBand`. Each beam names a source and
an aperture (use `undefined` for parallel light). Supply beam-normal
irradiance after filtering. The operation projects once, evaluates the
coating separately for each direction and adds the reflected contributions.
An empty selection has no reading. A selected dark beam has a reading
of zero with its source attached.

The [coupon](example/ink-coupon.ts) measures 0.676747 W/m² for two
8 W/m² beams at 0° and 60° on index-1.5 ink. One normal 16 W/m² beam
gives 0.64 W/m². The [press](example/rapier-ink.ts) follows an original
mark through a real split. Resolve its surviving face through the plate's
division and look up that material in the accepted shares. Mount the normal
on that share's body. Even at the same point, a fresh cut wall and an
inherited printed face can have different coatings.

For a moving receiver, [sample its lamps](example/lit-mark.ts) at the
same world point and accepted tick. Use `sameWorldPoint` when comparing
locations. Two nearby marks can have identical displayed coordinates
after a large translation and still retain distinct material offsets.
If a field lends a row until the next aperture lookup, call
`captureIncidentLight` on its response before measuring multiple bands.
It captures directions, powers, origins and identities in index order.

## Trigger a lamp from a solved contact

In [the pulse example](example/rapier-pulse-light.ts) a sliding lamp strikes
a support. The hit, pulse onset and first meter reading publish together.
A late refusal leaves all three pending. At the strike the tip is 1 m from
the meter and reads 8 W/m². Ten ticks later the intensity has halved and
the tip is 2 m away. The reading falls to 1 W/m². A stationary mount can
schedule just the next reading while continued pressure keeps the same
contact alive.

[The inspection lamp](example/inspection-light.ts) uses the same
[meter](example/light-probe.ts) with a rotating arm and a stationary
power field. Turning the tip away removes the reading at a fixed position.
Both examples run without a camera.

## Give a tip a glow or a lamp

[Two tips](example/glow.ts) have identical scene-linear colour. The presenter
uses that colour to draw a bright centre and a halo. Select an 8 W/sr point
lamp on one tip and its coated card reflects 0.32 W/m² at 1 m. Swap the
selection and the reflection moves while the two centres stay the same
colour. A selected lamp at zero intensity still has a source identity.

In [the strike example](example/rapier-glow.ts) the camera can crop out a
moving bulb while its card remains lit. An accepted impact switches off
the bulb. The sign keeps glowing and changing its paint leaves the sleeping
assembly and the meter alone. Run both installed examples with
`npm --prefix packages/motion-v2 test` from the repository root.

## Measure reflection from a coated spot

`reflectAt` takes beam-normal irradiance, the signed sourceward cosine,
and the ratio of transmitted to incident refractive index. It measures
the incident irradiance and reflected power per unit spot area in W/m²,
along with the unpolarized reflectance. The reflected result integrates
the outgoing directions.

```ts
import { reflectAt } from "@promptctl/candymotion";

const reflected = reflectAt({ unit: "W/m²", value: 8 }, 0.5, 1.5);
```

`example/printed-reflection.ts` rotates an authored normal with its
accepted carrier pose. `example/printed-reflection-proof.ts` compares
two live print spots and a direct coupon. The optical meter selects the
beam and the coating at its own spot. The camera has its own observer.
Run the installed proof with `npm --prefix packages/motion-v2 test`.

## Measure light through a stained pane

`transmit` takes irradiance just inside the material in W/m², the
travelled distance in metres and one band's absorption coefficient in
1/m. It returns the emerging irradiance in W/m². Supply the measured
interior entry after any entrance loss. A valid zero distance passes that
entry through in full.

```ts
import { transmit } from "@promptctl/candymotion";

const emerging = transmit(
  { unit: "W/m²", value: 8 },
  { unit: "m", value: 0.02 },
  { unit: "1/m", value: Math.LN2 / 0.01 },
);
```

`example/transmitted-light.ts` compares direct and serial filters, then
watches three bands through a change of path and an independently
selected coefficient. Repacking the coefficients and changing view gain
leave the readings available at rest. Run the proof in a fresh install
with `npm --prefix packages/motion-v2 test`.

## Keep exposure with its view

`example/exposure-view.ts` uses a retained accepted picture and a supplied
presentation clock. A one-second flash raises that view's selected patch
from .2 to .8. Its separate .2 reference darkens to .05, then recovers to
.1 and .2 over the next two seconds. A delayed paint still accounts for
both announced changes in the patch.

`example/rapier-exposure-proof.ts` runs two independent windows above a
resting native tile. It checks a missed flash, a failed paint, view
replacement and a refused physical interval. An independent light meter
stays at 4 W/m². The owed physical interval and its received strike match
the unattended branch. Run the installed examples with
`npm --prefix packages/motion-v2 test`.

## Reform the Glasswing sign

The installed Glasswing author measures the real aperture, rim origins,
transmitted band and carried varnish mark. One native assembly moves
three tiles and a fourth waiting wing. A coil pulse and steering each
keep their own delivery record. One shutter opening still leaves the
wing blocked. The accepted last opening lets it approach, brake and
rest contained in the destination. After an hour of quiet time a strike
moves the same free wing on its first eligible interval.

Run `npm --prefix packages/motion-v2 run glasswing` for both
installed comparisons. The headless score runs against record and
relocated packed materials, a reversal refused after a proposed solve,
a changed-goal retry, the 200-piece formation and exact continuation
where supported.

The study uses the same controller with an overview and a close-up.
Play to the reversal, close both windows and retry before reopening.
Open the shutters in order and retry the last opening. Once the sign
settles, flash the close-up and compare its exposure with the overview.
Strike the free wing and let its contact with the bumper settle.
The model uses planar rigid tiles, a prescribed coil field, one measured
transmission band and a sampled varnish mark. Each window applies its
own presentation gain.

Run `npm --prefix packages/motion-v2 run glasswing:live` locally.
The public version and both comparison transcripts are available on the
study page. [Glasswing](https://promptctl.github.io/cc-candybar/main/studies/glasswing/index.html)

## Set falloff and reach independently

`radialField` measures distance from a world point and hands metres and
the requested tick to an authored law. `inverseSquare` takes radiant
intensity in W/sr and returns normal-incidence irradiance in W/m².
`example/distance-light.ts` compares the ideal lamp with a separate
law defined at the origin and uses the existing pressure receiver.

`parallelFan` has a strict radial reach and a strict cone cutoff.
It returns a parallel velocity inside its domain and an absent sample
outside. `example/finite-fan.ts` selects the sample at the start of an
interval, ahead of the receiving body's motion. `example/gust-clock.ts`
shows an authored deadline for a co-moving fan and the difference between
withdrawn wind and present air at zero speed.

## Add compatible field samples

`additiveField` samples its selected members at one world point and
simulation tick. The author declares one vector unit for the sum.
The result lists the sources that contributed, including sources that
cancel to a present zero. If no source contributes, the reading is absent.
`example/field-sum.ts` compares vector addition with a separate
resistance-weighted wind law.

Use `acceleratedFlight` to bind a field to the same population that accepts
launches and paired impulses. It returns the reading, the launch input
and the acceleration input, plus a paired endpoint when given a mass.
Submit a world acceleration in m/s² to the acceleration input with the
selected live grain ID and `captureGrainAcceleration`. The trajectory
integrates it over that interval, after paired impulses and before new
grains arrive. `ballistic` supports this input directly.
Each grain takes one selected acceleration per interval. Compose the
applicable sources before delivery with the field law you choose.
`example/field-flight.ts` follows a cancelling field through removal,
refusal and retry on two storage layouts, then combines a launch, a
paired impulse and a field in one interval.

## Drive a flight with wind

`wind(world, massiveFlight, { sources, response, time })` installs one
prescribed wind response on a massive accelerated or interacting flight.
Adapt a velocity field with `velocityField` and combine sources with distinct
IDs. `linearDrag({ unit: "kg/s", value: 1 })` applies the relative velocity
once to the combined sample. Opposing winds give a present zero; a moving
grain still feels drag. Outside every source there is no load.

The response receives the combined reading, starting velocity and the life’s
mass. Set `time` to `"steady"` when fields and the response change only through
`installed.set(options)`; that edit wakes stationary grains. Use `"varying"`
for a response or field that can change with the simulation tick. Call
`installed.set(undefined)` to stop it. The last accepted reading remains
available through `frame.wind(id)`, including a life that expired at the end
of that interval.

Each accepted nonzero load also appears in `report.transfers` as a `"load"`
with source `"wind"`, the receiving `member`, its `interval`, and a
`WindReceipt` amount containing the force and sampled source IDs. Refused
intervals publish no loads; a retry reports only the accepted result.
`example/impact-wind.ts` runs opposing fans and moves one nozzle away to wake
a resting grain. Its two printed observations show the force and motion.

## Report a solved exchange

A joint solver that has already integrated an impulse returns its outputs
and `exchanges: [exchange(0, 1, "impact", impulse, copy)]`. The two positions
identify distinct outputs in that solver's layout. The `"solved"` record
names the solver, actual bindings and any covered ranges. It never enters
a receiver. Use the amount's own capture rule for data such as the contact
point and vector in `example/contact.ts`. A failed interval publishes no
record, and earlier accepted intervals remain in the call's report.

For one packed solver output use `whole(target, same, {has, exchanges})` in its
output layout. Both functions read the same proposed sample. Return the
exchanges between member symbols from `exchanges(sample)`, using the usual
`exchange(from, to, source, amount, ...capture)`. A self exchange or an end
outside `has(sample, id)` refuses the interval. The receipt names the one
output in both positions and identifies the actual ends in `members`.
See the two reservoirs in `example/contact.ts`.

## Resolve a physical consequence

A transformation runs an evolution with a decision as its result.
`draft.transform(rule, roles, provider, project, resolve, copy)` captures
a structured decision before another solver can reuse the same buffer.
Omit `copy` for a scalar. After all evolutions, `resolve(decision, edit, self)`
can propose membership changes in that same interval. Each call has its own
draft and local names. Return local names as a tuple and read the accepted
bindings, interval and revision from `advance.bindings(owner)`.

In `example/flight.ts` a vessel loses 8 mL to a new parcel. The resolution
sets the remaining amount, installs the parcel and records the movement
with `edit.move(from, to, source, amount, copy)`. Each change needs a debit
or donor retirement and a destination written or installed by that same
resolution. `edit.exit(from, source, amount, copy)` records an explicit exit
with retirement. Cancellation alone produces no such record. A surviving
writer still owns its outputs. In `example/collection.ts` one decision
replaces the receiver with its updated inventory and retires the donor.
The new receiver first advances in the next interval.

### Remap an attachment when material splits

In `example/fracture.ts`, damage reaches the threshold on the second
interval. The resolver supplies two region identities to `edit.split`,
a share for each and a check on the combined mass and momenta. Each share
is captured before the provider supplies another. The check sees its own
view. If it succeeds, the resolver can use the returned local names to
connect the successor that contains the live attachment point. The material
distribution and attachment must both succeed for any child to go live.

The accepted split record links each region to its binding and quantities.
The previous body and connection retire in that revision. A point on the
seam requires the author's choice. A unique surviving location needs none.

## Observe accepted changes

Use `world.watch([accepted(panel, p => p.width)], width => width > 3, notify)`
to receive an initial sample and one evaluation per relevant accepted revision.
The callback gets the result, revision and, for a timed world, the tick.
A grouped edit delivers one consistent sample. The watch ends on withdrawal
of a required reading, explicit `unsubscribe()` or disposal. A failing
observer stops and reports its own `failure`. Other readers keep working.
See `example/gauge.ts`.

An active controller uses `world.control(inputs, measure, (sample, respond) => …)`.
Submit an edit during the callback with `respond(d => d.set(target, value))`.
The returned receipt gets its `outcome` after this delivery finishes. Responses
run in submission order, each at its own edit boundary, before the next
simulation interval. Unsubscribing leaves already submitted edits in place.
The triggering edit or interval reports its own revision.

For immediate feedback, the measured scalar identifies the controller’s
progress. Use `respond(edit, progress)` when progress depends on another
quantity, such as a remaining count. A structured measurement requires
that explicit scalar. Returning to the same controller and progress value
along one chain refuses the repeating request with `repeated response`
and stops that controller. Two separate submissions can still be equal.
See `example/controller.ts`.

## Emit an occurrence

Use `draft.onInterval(({ end }) => ({ occurrences: [end.value], needs: [] }))`
for an alarm on the next interval. No input, stored output or history is
required. A solver can include `occurrences` in its result too. Each scalar
payload receives a distinct identity, origin, tick and revision in the
advancing call's `occurrences`. Within a tick this report follows physical
instant, breaking ties by producer declaration order and then array order. Refused attempts
contribute nothing. See `example/alarm.ts`.

Pass the producer to `world.subscribe(producer)` for a reader of subsequent
occurrences. Each `read()` returns this reader’s unread batch. The events
carry the same identities as the host report, even between slow reads.
See `example/deliveries.ts` for independent readers and a failed interval.

To merge streams, pass producers in the desired tie order, for example
`world.subscribe(second, first)`. Earlier revisions and instants still come
first. Each producer keeps its local order. A duplicate or inactive source
refuses the entire request. The host report uses declaration order for ties.

A scalar occurrence happens at the interval end. For an earlier event, supply
`{ payload, offset: { unit: "simulation ms", value: 2 } }`. The offset is
measured from the interval start. An offset outside the step refuses the
interval. The event carries that offset and its integer publication tick.
See `example/instant.ts` for a merge of three producers.

Withdrawal ends delivery after any final accepted events and one retirement
record. In a merged stream the other producers remain active. Calling
`unsubscribe()` on the reader instead drops everything unread. See
`example/retirement.ts`.

## Inspect live connections

`world.inspect()` returns an observation stamped with the accepted revision
and, for timed worlds, the simulation tick. Compare member IDs with your
bindings. `connections` lists ordinary roles and claims. `work` lists
calculations, their selected inputs, destinations and contribution routes.
Each ready operation has a `trigger` with the first reason it became due.
Later changes share that execution. A refused attempt retains its trigger.
`waits` lists explicit change filters. In a timed world `scheduled` lists
pending work in dispatch order and `wake` gives the current host request.
Pausing removes the host request while preserving the work. If one host
delay cannot represent a request, `unavailable` identifies its simulation
tick. The request remains pending and can be reached in smaller steps.
`responses` counts pending controller edits. See `example/reasons.ts`.

The view retains those identities and ranges without reading a value or
running a rule. See `example/inspect.ts`.

A passive recorder can call `world.trace([accepted(width)], log)`. Its
subscription starts at the next accepted revision. Each record lists the
initiating work, calculations evaluated, assignments with their ranges and
owners, and withdrawals. `changed` contains the positions of the selected
readings that actually changed. Use an empty input list for revision evidence
alone. A controller response gets its own revision. Match its controller ID
with the subscription’s `controller` field. Refusal adds no record.
See `example/trace.ts` and `example/collection.ts`.

Match the IDs in `trace.transfers` to the amounts in the advance report.
For a computed contribution, `origin.owner` identifies the installed sender.
For a submission, `origin.revision` and `origin.index` identify the accepted
record and its entry in `submissions`. Two independent producers can share
the same source label. See `example/attribution.ts`.

In `example/opening.ts`, editing the selected face changes its width to
4 while its published area is still 6. The next pure round publishes 8.
The gate inspects that area in the next interval, then waits with the
opening still uncovered. A current query reads the latest accepted values.
Keep the earlier query result to refer back to its revision.

## Ask when to advance

`world.time.wake` gives the next physical tick and the host delay to reach it.
When it is undefined, a host can leave its physical timer disarmed. Recheck
after an edit, wake or playback change. A live body or an unsatisfied
condition can remain in a sleeping world indefinitely. Pause retains work.
`world.needsCalculation` only describes what a direct pure round can do.
See `example/rest.ts`. The timer in `example/host.ts` compares absolute
host deadlines after elapsed time is accounted for. Its callback returns
true once for the live timer. Ignore cancelled or duplicate callbacks.
`example/sleeper.ts` exercises both cases and the 0.045× playback rate.

Return `{ kind: "change", input: "width", cause: "clamp width" }` in
`needs` to wait for the declared width reading. Only the selected roles
wake the solver on input changes. Every declared input remains available
when it runs. Without a change filter, changes to any declared input can
wake it. An accepted result replaces the previous requests. See
`example/wait.ts`.

A solver can return `{ kind: "at", tick, cause: "cooldown" }` alongside
a change wait. Choose a tick after the interval being proposed. At the
deadline the participant becomes ready for the interval that starts there.
If it runs earlier, its accepted needs replace the old deadline. See
`example/replace-deadline.ts`. At the last exact tick, a resting result or
a one-shot update can still commit. An edit or result requiring a further
interval is refused with `unrepresentable interval`.

For a one-shot source use `draft.at(tick, "open valve", signal, n => n + 1)`.
This retains the signal until the update succeeds or the request is withdrawn.
At the specified future simulation tick the operation receives the then-current
value. Failure leaves the source due, and the advance reports all completed
intervals. Correct the condition and retry with `time.advance(0)`, or withdraw
the source. See `example/source.ts` for both scheduled and live input timing.

At a shared tick the completed interval publishes first. Then `draft.queue`
has the same arguments as `draft.at` and runs in submission order together
with `draft.queueRelease(tick, cause, binding)`. A release withdraws a
still-live binding. Sources run next in declaration order, after responses to earlier edits have run.
A response takes its place behind already queued edits at that tick.
A response to one source can still cancel a later source. Cancelling a pending
source leaves earlier effects in place. See `example/queued.ts`.

Use `draft.emitAt(tick, "contact", "tap")` for a one-shot occurrence.
It publishes at the requested instant and retires in that revision. The
advance report and each subscriber see the same fact. It needs no output
value or subsequent solver interval. See `example/timed-emission.ts`.

## Advance simulation time

Use `createTimedWorld(scope, { unit: "simulation ms", value: 10 })` for a
10 ms step. `world.time.advance(4)` requests four intervals. A host can
instead supply `time.elapse({ unit: "host ms", value: 42.5 }, 1)`. This
accepts at most one interval. With one completed step, `time.backlog` is 3
and `time.remainder.decimal` is `"2.5"` simulation milliseconds. The clock
uses the decimal spelling of each numeric input. The exact remainder can
be closer to a full step than a JavaScript number can express.

Each result reports `completed` and `tick`, including on refusal. Retry
unpaid intervals with zero elapsed time. An explicit `advance(2)` that
completes one interval leaves the other to request with `advance(1)`.
The report includes all occurrences from completed intervals. See
`example/elapsed.ts` and `example/prefix.ts`.

`time.setRate(0.5, elapsed)` applies the elapsed host time at the previous
rate and switches only on success. Without an elapsed argument it changes
only future accumulation. `time.pause()` preserves the backlog and fraction.
Elapsed calls during pause add nothing. `time.resume(0.5)` resumes at half
rate. These controls leave catch-up to the next explicit request. Edits
and pure calculations remain available while paused. Timed `world.read`
and `world.evaluate` include the tick selected with the revision.

`time.delayUntil({ unit: "simulation tick", value: 4 })` predicts host
milliseconds. A paused clock gives `undefined`. Outstanding catch-up gives
zero. If a numeric estimate falls just short, the request moves up to the
next representable delay. The host still supplies actual elapsed time at
wake. Querying the clock schedules nothing. See `example/deadline.ts`.

## Sample a surface without a world

In `example/sample-sun.ts` the same beam samples a suspended plate face and a selected flake at ticks 1, 3 and 1. A second beam and a point-only reader use the same surfaces. The attributes in `example/solar-surfaces.ts` own the conversion from packed geometry to world metres and projected square metres. A selection follows its flake when the last row moves into a vacated slot. A captured population remains readable after disposal.

At 32 and 64 rows, each selected sample visits one row and copies no packed storage. Moving one row copies 32 bytes. Capturing all rows copies 1,024 and 2,048 bytes respectively into one new buffer. These counts cover Float64 data buffers and exclude identity tables, views and ordinary JavaScript objects. Sampling invokes no solver or scheduler.

## Add an interaction to a live world

Start with `example/solar-wind.ts`. On a one-kilogram body guided along world x, drag acts over 100 ms. A 4 m/s wind gives bodies moving at 0 and 6 m/s impulses of +0.4 and −0.2 N s. Changing only the second sample to 6 m/s removes its impulse. The mechanical receiver in `example/solar-mechanics.ts` accepts force at a point and integrates the combined load once.

In `example/solar-pressure.ts`, a fully absorbing surface receives incident intensity times projected area divided by light speed. The author specifies the sample tick and geometry. A current reading supplies the resulting force to that same receiver during the interval. `example/solar-loads.ts` checks individual points and forces as well as the aggregate motion.

| Reading at tick 0 | Plate | Selected flake |
| --- | ---: | ---: |
| Projected area | 2 m² | 0.5 m² |
| Force from light | 8 N | 0.5 N |
| Impulse with wind and light | 1.2 N s | −0.15 N s |
| Impulse behind a screen | 0.4 N s | −0.2 N s |

The prescribed beam supplies an external load. For a simulated emitter, one transfer accounts for the recoil of the source and the impulse on the recipient. The screen removes only the light. The wind and mechanical definitions do not depend on the illumination law.

In `example/solar-retarget.ts` an incompatible flake leaves the plate's next exposure pending. Replacing the beam's bindings in one edit redirects it to a valid flake. Both bodies keep moving. With half-second intervals their speeds go from 10 and 4.5 m/s just before replacement to 7 and 5 m/s after the next interval. Withdrawing the beam leaves wind alone to produce 5.5 and 4.5 m/s.

## Let a world sleep with an unmet goal

In `example/solar-rest.ts`, a gust ends at tick 1. That change is scheduled explicitly so even a body already moving at wind speed feels it. Both speeds reach zero at tick 2. The last drag evaluation at tick 3 requests no further work. The speed goal remains below 10 m/s, the flake keeps its connection and a reader still holds an unread stop. None needs a timer.

A new exposure at tick 360003 wakes the light calculation. Only the flake moves in the next interval. Two different exposure instants deliver two impulses even when the force is equal. Copying the same reading, changing paint or adding a passive observer leaves the world asleep. The example checks the same motion at 1×, 0.045× and with playback changes during the run.

The isolated collection probe runs this light interaction with 0, 32 and 64 unrelated sleeping bodies. A new sample evaluates the beam once. Adding a second receiver doubles delivery and integration while keeping one sample. One quiet tick and 360,000 quiet ticks both take two queue size checks, no collection traversal and no evaluations. These measurements count Map and Set operations, entries copied and collection allocations in one process. They exclude general heap allocation and wall time. There are no native solver calls.

## Recover after an interval refuses

In `example/solar-retry.ts`, the host supplies 250 ms for 100 ms steps. The first interval commits. If sampling or receiving the second exposure fails, the report identifies the participant and still contains the first transfer and speed event. The clock owes one step and retains 50 ms. After correcting the provider, calling `world.time.elapse({ unit: "host ms", value: 0 })` completes just that step. The body reaches 3.8 m/s, or 4.3 m/s if the plate's projected area changes to 3 m² before retry. The first report still accounts for its 8 N exposure after disposal.

## Resume the edited experiment

Run `npm --prefix packages/motion-v2 test` from the repository root. The installed consumer in `example/solar-continue.ts` saves at tick 1 with 250 ms carried forward, two unread velocity changes and a future exposure. It then continues, disposes the original world and restores into a new host with the bodies in reverse order.

Two trials save the same geometry and speeds of 6 and 4 m/s. Only the beam's recipient differs. The fresh host reads that choice from `pair.route` and the scheduled instant from `pair.appointment`. At tick 2 the speeds must be 4 and 0 for the first route, 0 and 4 for the second. In the latter case the 4 N pulse cancels drag for one interval. The flake emits no change of speed that tick, but drag must act again after the pulse.

The body supplies the rule for deciding whether sustained drag can still change its velocity. `example/solar-wind.ts` uses one, two and four internal updates per step. Their last representable speeds differ. Each sleeps without a tolerance or a global cutoff. The light and wind laws stay the same.

For an exposure scheduled at tick 5, the next impulse arrives in the interval ending at 6 and the world rests at 8. Moving that appointment to tick 12 moves rest to 15. An edit wakes one restored branch while its peer keeps its own time and pending work. Removing the beam leaves the wind and both bodies live.

## Continue in a fresh world

In `example/rebind.ts`, request `world.checkpoint({guarantee:"exact", version})` at an accepted boundary. The version identifies compatible definitions, state meanings and policies for this in-memory assembly. Use `restore(saved, freshScope, version, (draft, pair) => ...)` to declare the live participants again. Pair each saved identity with exactly one local declaration and return the locals your host needs as a tuple. Use `pair.endpoint(owner, role)` to select the saved endpoint of a named relationship. In `example/fracture.ts` one assembly recovers either surviving attachment without a second record of the decision. The result provides the world, its typed bindings, and an identity lookup for comparing associations. Even a scope shared by two branches gives neither authority over the other.

The version is an agreement by the author. The runtime checks membership and ordered bindings. Keep the concrete types of the original keys and fresh declarations so TypeScript can check values, submitted amounts and event payloads at pairing. Widening both sides to `Lifetime` erases that information. Supply equivalent operations, fresh closures for the new branch and no hidden evolving state. The retained inputs to capture functions are borrowed. Leave them unchanged and return either independent data or immutable shared data. For structured installations use `{exact: copy}` to declare independently retainable data. An ordinary capture function only promises a reading and cannot save a capability such as a field that samples a live host. Supply such operations in the fresh definition and keep their independent input data in storage. External storage opts in with `continuation: {exact: sample => ...}` when its detached reading completely describes it. The fresh provider uses that operation to take an independent copy before preparing its first row. Omit the capability if private state is missing. No callback, host resource or subscription is automatically reattached. Numerical agreement is unavailable.

The same request on a timed world carries the exact clock, including owed steps and the unrounded remainder. A stateful participant declares `continuation: "exact"` when the captured prior includes all evolving data, including random state, and the version identifies the numerical configuration. Its fresh definition must provide the same guarantee. Its initial value is never replayed. Give a receiver of structured submissions its own `continuation: {exact: copyAmount}` policy for pending amounts. In `example/outstanding.ts` two equal submissions retain their original revision and distinct positions on retry. The accepted report of a solved exchange never enters that queue.

Use `pair.outputs(owner)` for the ordered destinations and logical spans of a joint calculation. Input names remain independent of its outputs. For computed contributions, `pair.route(owner)` gives the saved receiving identity and any sending identity. In `example/routes.ts` the same assembly recovers either choice of target. Reading a route grants no authority to change it.

For pending work, declare fresh update operations. Use `pair.appointment(owner)` to recover its time, cause and target or payload. `pair.retired(key)` represents a release target that has already gone. The queue retains original precedence even when declared in reverse. A failed input can leave a host controller response pending. Exact capture refuses that response by controller identity. `example/appointments.ts` covers these cases.

See `example/resume.ts` for a fresh recorder and pin-dependent outcome. In `example/frontier.ts` independent readers retain the comparison they still need after a manual override.

Pass simulation cursors in order to `world.checkpoint(request, fast, slow)`. The restored `readers` tuple continues each selected stream with its own unread facts and producer tie order. Earlier facts retain their IDs and point at the corresponding fresh or already retired origin. Selecting the same cursor twice preserves one delivery position. Saving consumes nothing. A new subscriber gets only later events. See `example/unread.ts`.

### Install a mechanical observation

Use `boxes(draft, rapier, scene)` from the optional Rapier entry inside a
timed edit. Provide a gravity vector in m/s², centre coordinates and half
extents in metres, and density in kg/m² for dynamic bodies. Initial velocity
is in m/s. The returned pair names a read-only pose collection and its
numerical owner. Use `frame.get(id)` for a frozen pose or `undefined` for a
missing body. Each installation gives the box a fresh identity, available
as `frame.member(key)` and `pose.id`. To read or strike a box by name,
resolve `const id = frame.member(key)` on the intended installation
first. If the member exists, use `frame.get(id)` for later poses
and `target: { id, accepts: "N s" }` for strikes. Earlier box clients
that sent the description key directly to either operation need this
lookup. A live identity from another installation cannot read or strike
a box here, even if that box happens to have the identity as its name. Angle and angular velocity use
radians and radians per second.
A failed installation leaves the previous world intact. Withdraw both names
in one edit to release the solve and its storage. An individual reading
already captured from the collection survives their retirement.

See `example/rapier-install.ts` for two independent worlds built from the
same description and for a refusal during a later allocation.

A submission to the numerical owner supplies a world-space `Strike` in N s.
The receiver checks that the intended body can receive it before accepting
the edit. A receiver can reject a permanently invalid input in
`validateSubmission`. Its ordinary `receive` still combines all inputs at
the interval, including computed contributions. Only a successful interval
spends the accepted inputs. For simultaneous strikes on one body the
receiver sums linear impulse and moment about the body's current centre of
mass before changing velocity. Each component uses a deterministic,
compensated sum. Opposing impulses can cancel without rounding away the
body’s prior motion, and a pure couple can still turn it. Each receipt
retains the original point and source.

The integration takes one private Rapier snapshot at the start of each
block of 128 physical steps. If an attempt fails, the next solve rebuilds
from that snapshot and only the accepted native commands in the block.
A joint edit has one extra requirement. This fork queues changes to
sleeping groups that a snapshot taken just after the edit would lose.
The owner can restore the preceding snapshot and repeat the pending
native changes, including subsequent edits before the next solve.
On a loaded release that snapshot includes the completed motion.
`example/rapier-unlink.ts` checks both sleep ticks after a refused burst
and after adding a distant stop. Only captured native operations run
again. A sleeping world adds nothing to this log.
In `example/rapier-retry.ts` the supported box sleeps at tick 114 even
after rejecting tick 113. Restoring its position, angle and velocities
alone delays sleep to tick 163 on the pinned fork.

An ordinary refused interval can be retried. A nonfinite native state, a WebAssembly trap during
integration or failure to reconstruct accepted native history stops the
world with a numerical fault identifying the solver. The host still gets
the completed intervals and their facts. Dispose the stopped world.
A retained pose is suitable for display. It contains no contact history.
An exact application checkpoint identifies this unsupported installation
without interrupting the live simulation. See `example/rapier-loss.ts`.

### Watch a supported box

Open the [public studies and demos](https://promptctl.github.io/cc-candybar/main/studies.html)
for the live examples and recorded comparisons from each CandyMotion tranche.

From the repository root run `npm --prefix packages/motion-v2 run demo`,
then open [the local example](http://127.0.0.1:4173/). The checkout
supplies esbuild and the pinned Promptctl Rapier fork. Click **Reset** to
watch the drop again. Choose a slower speed for a closer look. Use **Detach
view** during the fall. **Attach view** shows the same body at its current
pose. Once the box rests, **Strike** sends an 8 N s impulse 0.5 m right
of its centre. You can also strike while detached.

**Floor response** records the first upward change in vertical speed after
the lower edge reaches the platform. In this drop the edge crosses at tick
55, the velocity responds at 56 and the body sleeps at 114. The readout
uses the accepted motion of this fixture. It does not measure contact
impulse. Time advances in 10 ms intervals even when the host changes speed.

Run `npm --prefix packages/motion-v2 test` for the installed headless and
display comparisons. In `example/rapier-screen.ts` the host waits 850 ms at
1× after rest. Strike affects interval 199 to 200. The floor responds at
281 and the box settles at 346. Both rests retain the original installation.

### Run the installed interaction study

Open [Suspended Plate](https://promptctl.github.io/cc-candybar/main/studies/interactions/view/live.html)
or step through the [recorded comparisons](https://promptctl.github.io/cc-candybar/main/studies/interactions/view/index.html).

Run `npm --prefix packages/motion-v2 run study:live` from the repository
root and open [Suspended plate](http://127.0.0.1:4174/view/live.html).
Play the clock, detach either view, and attach again to see the current
accepted scene. The two Retry controls let you continue after the plate split
and particle exchange are deliberately refused. At rest, Strike wakes the
marked piece again. The rate selector changes the physical clock.

`npm --prefix packages/motion-v2 run study` runs the same controller headless
and writes its accepted comparisons under `example/installed-study/evidence/`.
The installed package test runs this study with only the packed public API
and the pinned Rapier fork available to the author.

### Watch a cut piece

With the demo server running, open [the cut piece](http://127.0.0.1:4173/?part).
The 6 kg right side of the ring lands on the support at tick 75 and sleeps
at 139. **Floor response** here uses the first solved reaction for that
pair. Detach during the fall and reattach after it lands. The picture uses
the current pose and the recorder retains the response. **Highlight**
fades for 200 ms of display time, including at rest. **Strike** applies
24 N s upwards at the dark mark. Its offset turns the piece as it rises.

The same `example/rapier-part.ts` runs without a canvas. For the pixel
checks, open the browser console on the demo and run
`await import("./app/rapier-windows.js")`. This runs the headless, one-view,
two-view and irregular trials, checks the projected mark at two scales and
prints work counts. The package tests run the same trials in Node without
creating any DOM elements.

### Follow a printed mark through two landings

Run `npm --prefix packages/motion-v2 run demo` in the checkout. Open
[Marked plate](http://127.0.0.1:4173/?study). A downward 12 N s impulse at
the blue dot starts the plate turning. Watch the notch as it falls.
The first solved landing is at tick 60. After the plate settles at 407,
click **Strike** for an upward 24 N s impulse at the same point. It lands
72 ticks after the strike, then settles on another side. **Withdraw** removes
the plate and leaves the floor. **Reset** starts a fresh installation.

Try [red ink](http://127.0.0.1:4173/?study&ink=red). In the browser console,
`await import("./app/rapier-print.js")` checks the actual pixels for both
colours during rotation and checks that the mark clears on withdrawal.
It compares two views that skip frames
and change rate with a headless run on the same physical ticks.

Run `npm --prefix packages/motion-v2 test` for the clean installed examples.
The package test compiles and runs the geometry consumer before it installs
the Rapier fork.

- `example/marked-cut.ts` recovers the original ink on the only surviving
  front that contains the printed spot. In `example/print.ts` moving the
  drawing 10 units to the right leaves the source at (3.5, 2).
- `example/rapier-landing.ts` installs the plate using its source geometry.
  The physical setup has no canvas or host timer. `example/rapier-study.ts`
  supplies its accepted readings to the same presenter used for the box.
- `example/rapier-coupon.ts` also cuts a 2 m square from a 4 by 2 m blank.
  At unit density a horizontal force of 8 N over 10 ms gives 0.02 m/s.
  Moving the point from 0.5 m above centre to 0.5 m below reverses the
  spin from −0.015 to +0.015 rad/s. On the notched plate, moving just the
  dot from x = 3.5 to x = 3.125 changes the first spin from −24/71 to
  +3/71 rad/s. Both plates fall at 2.1 m/s after that first step.
- `example/rapier-rehearsal.ts` refuses the first solved landing and
  retries without adding time. The two accepted flights use 801 native
  steps with 648 solved pair records. The refusal adds 60 native steps
  including replay. An intervening 360000 idle ticks add none.

## Inspect the nearest material rim

`signedDistance(region, point)` measures the nearest actual contour in its
frame units. Material gives a negative distance. An opening or the exterior
gives a positive distance, and the rim gives zero. The guide needs only a
region and compatible point.

Use `nearest(region, point)` when choosing an anchor needs all the witnesses.
Its `points` contains every exactly nearest position, each with the oriented
rim spans in `edges`. A corner can be one point with two incident spans. The
same point also has its exact material coordinates, which a `materialFrame`
can recover even when distinct positions round to the same displayed values.
Choose a tie in the application according to the intended approach.

The installed examples `example/rim-distance.ts` and `example/rim-nearest.ts`
exercise the two queries. [Glasswing · Nearest rim](https://promptctl.github.io/cc-candybar/main/studies/glasswing/nearest.html)
lets you select probes and reverse the source rows of the pane.

## Follow a ray through material

`firstExit(region, start, direction, reach)` begins at an interior point in
the region's material frame. It reports the first departure point and
its incident material spans, with the traveled distance in frame units.
The direction is a nonzero pair in those axes. Reach is finite and
positive and includes a departure at its exact endpoint. An absent
result means the ray reaches no departure within its reach.

A grazing point does not stop the ray. If the ray travels along the rim,
it leaves at the far end only when it then travels in empty space.
The pure operation uses the region and ray, so an interior triangulation
edge has no effect.

Run the installed `example/ray-exit.ts` or open
[Glasswing · First exit](https://promptctl.github.io/cc-candybar/main/studies/glasswing/ray.html)
to vary reach and compare the open, solid and stepped panes.

## Measure the material between two points

`materialSpans(region, from, to)` returns the positive-length interior
intervals in travel order. Each span has a `length` in material units and
two points, `start` and `end`. A point on the rim lists the incident
`edges`. A segment endpoint clipped inside the pane has an empty list.
An isolated touch, travel along a rim or a zero-length segment adds no
material. Reversing the endpoints reverses the travel order.

For a mounted pane, use `materialFrame(origin, metresPerUnit).fromWorld(point, pose)`
to place each end of the beam in material coordinates. Multiply the
returned lengths by the same metres per unit. Keep the returned points
when querying the rim again so that exact intersections survive.

The [installed stencil example](example/material-spans.ts) follows a ray
along an opening. The first departure is 3.75 units away, but only 1.75
units of the path are in glass. A separate moving blade blocks one of two
light paths even while the camera hides it.

## Locate material in a flat part

In `example/region.ts`, construct `new Region(frame, contours)` directly
from iterables of points in that representation. Each contour closes from
its last point to its first. Omit the duplicate closing vertex. Contours
must be simple and may nest but cannot touch or intersect each other.
Each crossing toggles coverage regardless of winding or contour order.
`locate(region, point)` returns `material`, `void` for an enclosed opening,
`boundary` on any edge or `exterior` outside the outlines. The region owns
its captured vertices. The provider can immediately reuse its packed rows.

For a direction, call `boundaryNormal(region, point)` as in
`example/boundary.ts`. The result is missing off the boundary, unique on
a straight wall and shared at a corner. Choose among incident normals
by direction. They are unit vectors pointing out of the material in the
region's own frame. Captured contours run with material on the left.

`area(region)` returns square coordinate units without computing a first
moment. `measure(region)` returns both that area and the
centroid as a point in the selected representation. The centroid can lie
outside the material, as in the hollow plate in `example/measure.ts`.
The calculation lifts coordinates to a common scale, sums exact signed
products and returns numeric measurements.
Orientation uses the same exact coordinates. An area that cannot be
represented by a positive finite number raises a RangeError.
Measurements use no world, density, renderer or solver.

`example/live-area.ts` uses `accepted(panel, p => p.shape, sameRegion)`
to run `area` when the selected outline changes. The comparison uses exact
vertex coordinates and representation. Loop order, winding and starting
vertex can change without waking the measurement. The provider moves two
parts within a single coordinate buffer. A triangle replaces the plate in
its old slot and responds only to its own edits. The old reading survives the move,
a new opening and disposal.

## Measure the first meeting of two translations

Use `firstEncounter(a, b, horizon)` with two `TranslatingBox` values. Each box
has a local identity, positive half-extents in metres, a world centre and a
constant world velocity in metres per second. The boxes keep their orientation
aligned with the world axes throughout the supplied simulation-ms interval.

An `entry` gives the first time the shapes meet on their way into overlap. A
`touch` gives boundary contact such as a graze or a departure from an initially
closed gap. Both include a time offset and local points on the two shapes.
`overlap` identifies interior overlap at the start, and `miss` identifies
separation throughout the supplied interval. The horizon includes its
endpoint. The query orders meetings using the supplied coordinates before
rounding the reported time.

Run `example/encounter-gauge.ts` for the moving pair at 40 ms and
`example/light-curtain.ts` for the same query on an independently packed gate.
The gauge shows both endpoints and the local witnesses. An owner that acts on a forecast
still needs to resolve its live participants and check the actual evolved pose.

## Receive a moving parcel

Install `assemblyWithReception` when the scene can act on a crossing inside
a simulation interval. Its state, load inlet, reception inlet and events
handle refer to one numerical assembly. Submit point forces and impulses
through the load inlet. Submit an issued `reception` with `captureReception`
through the reception inlet, naming the live parcel, pickup and fixed-latch
policy.

The owner applies the admitted start impulses, measures the declared
translation and privately advances to the forecast. A retained latch uses
the actual local witness on each evolved body. The solver integrates the
rest of the same interval, then publishes one accepted result. A wall can
block an otherwise valid forecast. It leaves a measured miss and no new
connection. Retrieve the matching result with `frame.reception(request)`.
Release an accepted latch with its ordinary connection ID.

Run `example/rapier-reception.ts` to compare the wall, free flight, a
successful latch and a refused attempt retried with a changed start impulse.
The [Lantern Relay press](https://promptctl.github.io/cc-candybar/main/studies/lantern/press.html)
uses the pickup in a continuing production run.

## Collect a parcel or account for its exit

Choose `collect` or `outlet` on an issued reception request. The collection
retires the donor and changes the receiver's mass, local centre, inertia and
motion in the same accepted interval. An outlet reports the donor's departed
mass and motion while the local pickup keeps its own balance. Both results
retain the actual witness.

A box can declare `motion.kind` as `dynamic with mass` and supply
`massProperties` in kilograms and kg·m². The accepted pose's `mass.centre`
is in its body frame. Use `bodyPointVelocity` for a marked local or world point.
Loads at that point use the same lever from the current mass centre, while
`worldPoint` continues to place the mark from the material origin.

Run `example/rapier-collection.ts` to compare the next strike at the new centre with a strike at the original
mark. Try the interior meeting to see how the remaining rotation changes its
lever.

## Measure along a supplied path

Use `polyline(frame, knots, metresPerUnit)` with ordered named knots in one
planar frame. Use the scale for authored material coordinates. World
coordinates already use metres. The length and query distances use metres.
A sample contains the point in the supplied frame, the forward unit tangent and the selected
span's two knot names. A co-located repeat adds no span. An exact interior
join selects the outgoing span. Both ends can be sampled, and the last one
uses the last incoming span. A distance outside those ends is refused.

The sampler measures spans using their relative coordinates. It keeps
exact cumulative travel between represented stations and retains the
supplied coordinates at each knot. A large origin translation can change
the rounded display without changing the material point or its bearing.

Run `example/lantern-path.ts` for the gauge and
`example/lantern-inspection.ts` for the independently placed inspection
label. Compare the mark's bearing at and around the 2 m corner of the 3 m route.

## Follow a closed rail

Use `closedPolyline(frame, knots, metresPerUnit)` to close an authored
route at its first knot. Its length describes one lap. It samples signed
distances and wraps them within that lap. At the seam and other exact
joins, the outgoing span gives the bearing. A frame includes its forward
tangent and the matching planar left normal for an offset mark.

A near-seam request keeps its selected side even when the result's
displayed coordinates coincide with the seam. Reversing the traversal
changes both directions while retaining the declared seam. Run
`example/lantern-rail.ts` and `example/lantern-offset-head.ts` to inspect
both ends of the lap and the actual turn.

## Place marks at a chosen pitch

Supply `pitchSites(path, { origin, pitch, end })` with a path returned by
`polyline` or `closedPolyline` and origin and spacing in metres. Set the end policy to `include` or
`exclude`. A closed rail uses an excluded lap endpoint, so the next lap
does not repeat the seam. The iterable returns each site's displayed
distance and positioned sample. The exact station selects its span
before that distance is formatted.

A printer or sensor author chooses the identity and lifetime of each
installed mark. Recomputing the spacing gives new placement suggestions.
It does not change the identities assigned by the application. Run
`example/lantern-pitch.ts` for a kept registration mark and
`example/lantern-pitch-sensor.ts` for an independently placed detector.

## Appoint a front along connected material

Supply `connectedRoute(from, to, bridges)` with named regions and their
surviving bridges measured in millimetres. The shortest connected route
retains its length for timing. Across an opening the target is unreachable
unless another bridge connects it.

`beginFront(route, start, rate)` takes an absolute simulation time and a
front speed in mm/s. Supply `{kind: "time", at}` with absolute milliseconds
or `{kind: "tick", tick, step}` with the world's accepted clock boundary. The front reports `progress(at)`
and `retime(at, rate)` carries forward the distance already travelled. `due(step)` gives the first simulation tick reaching the
target. An equal rate keeps the same front. A completed front retains its
arrival time, and a disconnected route has no target appointment.

The support author prepares the selected live connection at the boundary
before its deadline. If a rate edit moves the preparation to the current
boundary, the same accepted edit prepares the new appointment. The
connection opens at the accepted end of its interval. The independent coating author uses the
same calculation to schedule an observation. Run
`example/lantern-coating.ts` and `example/rapier-lantern-release-proof.ts`
from a clean package installation. They compare the two initial rates, an
edited appointment, interrupted stock and a refused release paid with zero
new host time. The Lantern Relay press uses the release to determine which
moving stencil the pickup can catch.

## Retain wear on a selected bond

Create `damageHistory(bond)` for the selected live material bond. Use
`damageTap(bond, load)` to nominate a load in newtons. Each new tap has its
own identity, including two taps of the same size. `proposeDamage` gives
an immutable candidate score and opening using the supplied cumulative
law. A spent tap or completed history returns no new candidate.

Record the candidate after the native owner confirms the exact issued
actuation and the connection result for that interval. The author can
read the stored wear headlessly. The paper observer can restore the
partial score through a fresh exact provider independently of native
continuation.

The installed examples `example/rapier-lantern-damage-proof.ts`,
`example/rapier-lantern-damage-stale.ts` and `example/lantern-damage-history.ts`
exercise partial wear, the strict threshold, one opening, refusal and
retry, interval-scoped evidence and restored history.

## Find the glass common to two panes

Pass two immutable regions in a common frame to `intersectRegions(a, b)`.
The reply distinguishes an empty gap, touching boundaries, and positive
overlap. Edge and vertex touch both report zero overlap. To inspect an
authored contact mark, use `nearest` on each input. For overlap,
`material.region` is a Region that a gauge can pass to `area`. The printer
can use the same result to trace its rim.

`material.originsAt(point)` gives the original oriented edges at the
exact point. Each reading identifies the declared operand and the
original region. Coincident surviving walls may supply both origins.
The operand distinguishes authors even if both supplied the same
immutable Region. `material.survivors(operand, source, point)` follows a
selected source to the surviving rim spans. An output point at an edge
intersection retains its exact coordinate. Keep that point or capture
it with `capturePoint` to use it in a later query.

The geometry uses the preserved material contours. If the selected
result would require touching or self-intersecting contours, it cannot
form a Region and raises a RangeError. Run `example/combine-panes.ts`
in a clean installation, or open
[Glasswing · Combine panes](https://promptctl.github.io/cc-candybar/main/studies/glasswing/combine.html)
to compare the material and the printed source at the mark.

Use `uniteRegions(a, b)` to retain material covered by either region.
It returns the combined material with the same rim correspondence. A
shared wall disappears if the union contains glass on both sides. On an
exposed coincident wall, each original edge remains available to the
printer. Adding the same glass again leaves the measured area unchanged.

Use `subtractRegions(a, b)` to retain the material in the first pane
after removing the second. The result is absent when the cut removes all
material. An exposed cutter edge names the second pane with its original
direction. The combined rim runs in the opposite direction so its
material remains on the left. If the cutter merely touches the outside
of an original wall, the surviving wall still comes from the first pane.
In `example/subtract-panes.ts`, a required pinched contour refuses the
pane edit. Moving the same cutter inward produces an interior opening and
publishes one new layout. The earlier rim reading remains available.
The inspection mark samples the currently accepted layout directly.

## Measure a blocked footprint

Give `footprintCoverage(placed, obstacles)` a placed Region and an
iterable of `{id, region}` obstacle readings in the same frame. Each
symbol names a selected obstacle. `overlapping` reports positive
material overlap and `touching` reports boundary-only contact. The
caller can decide which of those relations prevent passage.

`blockedArea()` measures the total covered surface in square frame
units, counting material shared by multiple obstacles once. Shapes
meeting at a point can still contribute their full area. If a positive
area is outside the numeric range, its measurement raises a RangeError
and the overlap remains available as a separate fact.

Run `example/footprint.ts` in a clean installation, or open
[Glasswing · Blocked footprint](https://promptctl.github.io/cc-candybar/main/studies/glasswing/footprint.html)
and try the two shutters, a duplicate and a touching-only obstruction.

The live `example/rapier-clearance.ts` assigns the numeric blocked area
to a meter and gives the parked body's drive just its aperture's
permission. An unrelated aperture can clear and a spare tile can move
under the same Rapier owner. Opening the first relevant shutter still
holds the wing. Refusing the last opening preserves the accepted meter
and pose. A valid retry gives the 2 kg wing one 4 N force during its
first 10 ms interval. Try the actual controls in
[Glasswing · Approach clearance](https://promptctl.github.io/cc-candybar/main/studies/glasswing/approach.html).

## Cut along a line

Use `cut(region, from, to)` with two distinct points in the region's frame.
The line extends through both points. Each part retains its `region` and
`newEdges` in the source coordinates. A line that opens no material leaves
the region whole. The two walls of an opening never create a bridge across it.
See `example/cut.ts` for a hollow plate, a diagonal and a three-part cut.

An intersection keeps its exact proportions internally. Keep the point or use
`capturePoint` to query it again. Reconstructing it from just its numeric
`x` and `y` uses those rounded coordinates. A result that cannot be
represented as simple, disjoint contours raises a RangeError. For instance,
a line grazing a hole at one vertex can leave a hole touching the new outline.
The source remains unchanged.

Use `mapCut(sourceFace, resultFrame, parts, place)` to place the parts.
The optional `place(region)` returns the location of the source origin in
the result frame. Each entry in `pieces` keeps the source-frame region,
a placed front face and the newly exposed walls with their own faces.
`sourceAt` and `survivors` implement `Partition` over those same pieces.
Use `pieceFor(face)` to find which part carries a front or wall, even if
the wall has no source artwork. An unknown face has no part. A face from
another representation raises a RangeError.

Use `captureSurfacePoint` to retain an anchor from a borrowed reading and
`sameSurfacePoint` to compare anchors. This includes face identity, frame
and the exact local position. Rebuilding a point from just its displayed
x and y can lose an intersection or move it to the opposite side of a seam.

Use `inheritSurface` once per cut to carry a point measurement forward.
In this example the new wall gets a separate finish. The untouched front
continues to read the printed pattern, including after another cut.

```ts
import { Region, cut, mapCut, inheritSurface, type Face, type Point } from "@promptctl/candymotion"

const sheet = Symbol()
const at = (x: number, y: number): Point<typeof sheet> => ({ frame: sheet, x, y })
const face: Face<typeof sheet> = { representation: sheet, domain: "face", id: Symbol() }
const strip = new Region(sheet, [[at(0, 0), at(4, 0), at(4, 2), at(0, 2)]])
const split = mapCut(face, sheet, cut(strip, at(2, 0), at(2, 2)))
const ink = inheritSurface(split, mark => mark.local.x < 2 ? 70 : 220, 35)
const { front, walls } = split.pieces[0]!
const local = at(2, 1)
if (ink({ face: front, local }) !== 220 || ink({ face: walls[0]!.face, local }) !== 35)
  throw Error("lost face at the seam")
```

For a view, pass that sampler to `rasterFace(camera, tile, placedFace, ink)`.
The tile has a view frame, an integer origin and dimensions in backing pixels.
Each covered pixel centre reads a byte. Outside the viewport, through holes,
and where the sampler returns `undefined`, the tile carries zero. Upload the
result with `new RasterUpload(tileInk)`. Keep a constructed point intact
when calling `sampleInkPatch(patch, mark.local)` to preserve exact coverage.
[Moving patches](example/moving-patches.ts) draws a rotated, recut map in
two views and uses the same correspondence for a gauge without any view.

In `example/cut-ink.ts` the right half moves ten units. Its sample at
(13.5, 2) inherits (3.5, 2). The face on the new wall at (12, 0.5)
reports `"new surface"`. Its front at the same point inherits (2, 0.5).
An application can choose an edge color without editing any part.

`example/pinned-cut.ts` uses the same mapping in an ordinary edit on
an unpainted sheet. A required connection on the seam prevents retiring
the original until a side is chosen. Changing the accepted outline
invalidates a pending cut. Moving just the pin allows the same proposal
to resolve against the live point. Only the accepted edit publishes the
new material and replacement connection.

## Find connected material

Give each region a `regionId()` independent of the drawing and carrier.
Use `bonded` to name the bridges. Each call issues fresh bond IDs.
Sharing this immutable value shares its identities. For independent stock,
construct the bonds inside each allocation and address the live reading.

```ts
import { bonded, connectedRegions, regionId } from "@promptctl/candymotion";
const a = regionId(), b = regionId();
const upper = Symbol(), lower = Symbol();
const ring = bonded([a, b], [{key:upper,a,b}, {key:lower,a,b}]);
const first = ring.without(ring.bonds.find(bond => bond.key === upper)!.id);
const joined = connectedRegions(first); // one group, both regions
const apart = connectedRegions(first.without(first.bonds[0]!.id)); // two groups
```

`without` accepts one or more live IDs together. Repeating a removal,
using a name or addressing a bond on a different ring fails. Prior
readings still describe the original material. The connectivity query
also accepts independent iterables of region identities and endpoint
pairs. Group order follows traversal. Use identities to compare members.
In `example/bridges.ts` three pieces touch pairwise, but the two named
bridges form a chain. Removing either one isolates a different piece.

In `example/live-bonds.ts`, the same query runs against an admitted plate.
Opening the last bridge requires a valid anchor. A shared point with no
selected face or a point off that face leaves the bridge intact. Selecting
a surviving side lets the edit publish. The storage provider takes a
nonempty list of bond IDs. The author groups that command with an anchor
edit when both must succeed together. Moving the point along the seam or
changing the tint reads no bond data. Relocating a row preserves its
accepted graph and the identity of each surviving bridge.

## Test a connection under an applied force

Choose the load before any receiver adds it to the other forces.
`axialForce` projects the two components in newtons onto the supplied
world direction. It rounds the signed projection once to binary64. For
example, (14, 2) N projects to exactly 10 N along either (3, 4) or
(1.41, 1.88). A negative component is compression. `overload` gives
the signed result to the author's predicate. On failure it returns the
named connection, actuator, pull and interval as a retained proposal.
The mechanical point of application can still be in a body frame.

```ts
import { overload, type Interval, type BondId } from "@promptctl/candymotion";
function testBridge(connection: BondId, actuator: symbol, interval: Interval) {
  const force = { x: {unit: "N", value: 12}, y: {unit: "N", value: 0} } as const;
  return overload(
    { connection, axis: { frame: "world", x: 1, y: 0 } },
    { actuator, force }, interval, pull => pull.value > 10,
  );
}
```

In `example/rapier-tension.ts` one jet supplies 12 N. In another run that
jet supplies 10 N and a second jet at the same point supplies 2 N. Their
motion agrees. Only the first selected jet exceeds the threshold.
`example/drive-load.ts` tests the accepted connection during the actual
simulation interval and supplies the current force to the receiver.
A copied command keeps its identity. A fresh command of equal strength
acts again. The load is prescribed by the author. These measurements
cannot tell how a single carrier distributes stress between two bridges.

### Open a loaded connection

Run `npm --prefix packages/motion-v2 run demo` and open
[Twin Comets](http://127.0.0.1:4173/comets.html). Set playback to 0.045×
and press **Fire**. Watch the two 1 kg halves reach +0.02 m/s together.
The seam opens on that tick. The next tick sends them out at −1.98 and
+2.02 m/s. Switch to 1× for the impacts. Turn both views off during
flight and open either again to see the accepted poses.

`example/rapier-comets.ts` uses `const request = actuation(force, seam)`
from the Rapier entry point. The force acts for one interval with the
connection intact. The optional second argument names a live connection
on that body to release after the solve. Keep the immutable request.
`captureLoad` preserves its identity and `frame.applied(request)`
checks that particular firing in the reported solve. Two independently
issued forces add even when their values match. An edit that queues the
same firing twice or requests two openings of one seam refuses before
publication. A conflict with a computed sender refuses the interval.
Withdraw that sender and retry with zero new elapsed time.
In `example/drive-load.ts`
the author checks the current result and interval before accepting
a failure and scheduling a response. Withdrawing the sender cancels
the effect even if the independent test still predicts a break.

In `example/rapier-bridge.ts` the same confirmation opens the upper
bridge of one plate. A balancing load leaves its centre still.
The moment turns the plate and a later pull accelerates all 12 kg
through the surviving bridge. Refusing the stock change rolls back
the physical interval and both inputs remain available for retry.

## Carry motion to a new centre

`plateMass(region, { metresPerUnit, kilogramsPerSquareMetre })` gives
mass in kg, central inertia in kg·m² and a centroid in source coordinates.
Use `plateFrame(parent, metresPerUnit).motion(centroid(child), pose)`
to express the same rigid motion at a new centre. Its position and velocity
are in world axes. The angle and spin stay with the material. A dynamic
body can start with `spin` in rad/s alongside its `vx` and `vy` in m/s.

In `example/carried.ts` a plate spinning at 6/7 rad/s separates into
halves centred 7/6 m either side of the old centre. Their opposite
1 m/s components account for 14 kg·m²/s of angular momentum. Try the
quarter-turn and unequal beam examples without installing Rapier.

For a live plate, `onCarrier(id, region, mark)` binds the default fracture
directly. Use `onCarrier(id, division)` to reuse a prepared pattern, then
submit `separating(split)` to the assembly. Each installation gets its own
child lives. The children inherit the solved parent's motion at their own
centres. `example/rapier-impact-motion.ts` checks the handoff against an
intact moving peer and tests opening and closure at every rotated seam.

Use `breakOnImpact(world, state, port, id, region, rating)` to install a
response for a live plate. The rating is an impulse in `N s`. A new solved
normal reaction strictly above it selects a fracture for the next interval.
The collision has already changed the body's motion, so the break adds no
second impulse. An optional `FractureLayout` controls the cut.

The result contains a `plan` query and a `withdraw(draft)` operation. Read
the plan with `world.evaluate(response.plan)` to find the issued split and
its child keys, including after a host call has crossed the break. A pin
on the new seam can follow that split before retrying a refused interval.
Withdraw the response to retire its private work and pending plan.
`example/rapier-impact-response.ts` exercises the automatic and commanded
breaks, both refusal boundaries, pin selection and withdrawal.

Pins follow a unique surviving piece automatically. For a pin on a fresh
seam, select its destination with a `follow` edit before accepting the break.
`example/rapier-impact-joints.ts` checks two departing panels, a rejected
handoff and retry, impulse transmission and explicit release of a fixed joint.

### Break a moving plate under load

Run `npm run demo` in this package and open
[Split Press](http://127.0.0.1:4173/press.html). Pull A and watch the
other bridge hold the rotating plate. Pull B and strike the copper half.
The turquoise mark stays on its material as the halves separate and the
copper half rebounds off a rail. Try detaching the view before the second
pull, then reattach it after the strike.

In `example/rapier-panel.ts`, `dividePlate(region, from, to)` names the
surviving regions before mechanical admission. Two installations can use
the same pattern. Address material through its stock or issued share.
Use `const split = onCarrier(id, division)` from the Rapier entry point
to issue fresh body description keys. When a bridge fails the author tests
the remaining connectivity. Only the last pull uses
`separating(force, split)` with that binding.

A cut can visit the same material in either direction. `example/rapier-press-playback.ts`
checks the rebound after reversing it. `example/rapier-split-order.ts`
reverses two simultaneous commands. The solver admits replacements in
the existing carriers’ order and uses exact ordered contours within
each cut. The pattern keeps its own order.

The loaded carrier participates through the interval. Its replacement
inherits the actual motion after contact. A material transformation checks
the delivered requests and distributes the original stock once. The
press reserves one cycle using a claim. Withdrawing its distributor
prevents the interval from committing. Call `reattach()` on the accepted
request and retry the owed interval without submitting another load.

`frame.participated(id)` identifies members of the solve that supplied
the frame's contacts. `frame.member(split.key(part.id))` resolves a successor's live
ID. Use `get` and `canReceive` for current poses and load targets.
`example/rapier-separation.ts` strikes a stop with 48 N s and applies
two 12 N forces for 10 ms. The stop takes about 48.24 N s from the
original plate. Neither newly issued body can explain that exchange.

### Release a few members at a time

To reuse one partition on several moving objects, give each `PartitionedPlate`
the shape `{ kind: "partition", division, metresPerUnit }`. Each starts as
one plate. In the Rapier entry point, call `plateStock(frame, id, division)`
with its first admitted body ID. Keep the returned stock and obtain a
member with `stock.member(part.id)` for each part you want to follow.

Call `stock.release(frame, [member])` on the current assembly reading.
Submit `separating(release.split)` through the usual load port. A pin
on a shared seam can follow `release.destination(member)` in that split.
After acceptance `stock.resolve(frame, member)` on the new reading gives
the current body and its material region. Use that region as the origin
for `plateFrame`. Retain the member for a later selection or claim.
A stale body ID or a member of a different installation cannot release it.
Use `frame.canSeparate(split)` to check the carrier and its partition.
An ordinary point load can still reach the support. Choosing an unrelated
cut of that same outline would discard the stock's member identities.

Waiting members share the remaining mass, even across disjoint islands.
The last member already has independent motion and keeps any physical
attachment. A removed member resolves to `undefined`. A group that would
leave a pinched outline outside the Region contract refuses before a
load can be queued. Choose the full group together so only the resulting
outline has to be representable.

`example/rapier-weights.ts` measures translation and spin by striking
the remaining rack after two successive releases.
`example/rapier-printed-stock.ts` uses the original ink and a seat claim
through a failed release and a retry on two copies of the same pattern.

### Keep a pin through separation

Attach a pin to the parent using `plateFrame(plate, scale).on(id, mark)`.
Choose the marked front through `mapCut`. If two fronts survive at the
mark, the author must identify which one keeps the pin. Supply its
region ID from `division.idOf(map.pieceFor(face)!.region)` and the original material point with
`world.set(state, { kind: "follow", id: pin.id, split, part, at: mark })`.

The choice records a destination on the live pin. It leaves the current
joint and velocity alone. The solver checks the exact material point
against that anchor and the chosen part. It solves the loaded interval
with the original joint, then attaches the same pin identity to the
new body at the recomputed arm. Release an attachment explicitly if it
ends with the body. An unresolved pin refuses separation. You can supply
the missing choice and retry with zero elapsed time.

`example/rapier-anchored.ts` compares a headless solve with a watched
retry. It keeps a 3 N s impulse through the pivot separate from the
free-flight balance. The support takes that impulse. The next strike
swings the chosen half around the same point.
`example/rapier-split-cost.ts` records pose reads, snapshot bytes,
replay steps and copied map entries. Native checkpoints and roster
edits grow with the assembly. A steady interval reads just the mover.
Moving both ends of 8 or 16 pins to the two new plates copies 16 or
24 entries respectively across all maps in that handoff.

## Draw and pick a material surface

Use `tessellate(region, maxEdge)` to get counterclockwise triangles in the
material frame. Omit the maximum edge length for the base decomposition.
Each triangle has three `corners` and three `walls`. Entry i names the
directed source wall from corner i to the next, or is undefined for an
interior edge. Subdivision preserves that incidence. Use the source region
for pins and measurements so changing the drawing leaves them in place.
See [the opening and bridge example](example/mesh.ts).

## Carry print across a cut

Give each source triangle a `Face`. Call `cornerPatch(face, corners, texture)`
with its ordered material points and a corner attribute. Its reader receives
the face and a local index (0, 1 or 2) and returns `{ u, v }`. The patch
captures those three readings immediately, so a packed provider can reuse
its cursor. Call `patch.sample(point)` for an interpolated coordinate inside
that face, including its edges, or `undefined` outside it.

Build `const mesh = tessellate(piece.region, maxEdge)` once for a surviving
piece. Use `mesh.flatMap(patch.transfer)` for each source face. Transfer
clips one supplied material triangle against that face. Each result
has the source `face`, three `corners` and the corresponding `uv` triple.
Shared positions can carry different values on different faces.
Use `mapCut` to identify the separate exposed walls and supply their finish.
See [two prints at the same seam](example/corners.ts) and
[wall appearance](example/cut-ink.ts).

## Use an outline for collision

`collision(await loadRapier(), region, { metresPerUnit: 1 })` converts
material coordinates to body-local metres about the centroid. Supply
`origin` in the material frame to use a different body origin. Use
`metres(point)` and `material(localPoint)` to go between these frames.
The conversion rejects collapsed contours and triangles with an
unrepresentable signed area in native precision.

Pass `maxEdge` in the options to `collision` or `lamina` for a triangulated
proxy with its own spacing in material units. Omit it for compact collision
shapes. Both use the original outline for area and placement. See
[the moving plate](example/rapier-mesh.ts).

The profile's `shape` is a Rapier compound for collision solving.
For an orthogonal outline we use native cuboids where the rounded walls
stay ordered and shared edges coincide. If two encodings of the same wall
would disagree, the converter tries a common binary grid on that axis.
The fit can move a wall by one float32 spacing at the largest coordinate
magnitude on that axis. If distinct planes would merge we use conforming
triangles. Two triangular compounds meeting at the ring's cut could
report a metre of penetration on this fork. Test both approach and
departure when selecting a collision representation.

For a fresh oblique cut, the solver sweeps perpendicular to the cut and
uses convex cells with a shared contact axis. `example/rapier-oblique.ts`
pushes both into and away from the new wall. Material division can succeed
even when a tiny cell cannot be represented by the native fork. Direct
submission checks the replacement shapes before reserving that carrier.
A refusal leaves it available for a different cut.

Shared edges receive the fork's internal-edge correction. A raw ray from
inside a triangle can still hit its diagonal. Use `locate` and
`boundaryNormal` on the source region for material queries. See
`example/rapier-profile.ts` for a rotating coordinate frame, a
frictionless slider, and conversion of a comb with staggered teeth.

For uniform plate material use `lamina(R, region, { metresPerUnit: 1,
kilogramsPerSquareMetre: 1 })`. Pass the returned `collider` directly to
`world.createCollider`. It includes the compound and the area, centre
and polar moment integrated from the contours at the supplied density.
Creating a fresh descriptor from just the collision shape loses those mass
properties. A dynamic body needs both its mass and central inertia and
their reciprocals to fit in native precision. See `example/rapier-mass.ts`.

Use `materialFrame(origin, metresPerUnit)` from the main package to place
a point without building a native shape. `plateFrame(region, metresPerUnit)`
selects the exact area centroid as origin. Neither needs a mass or a representable
area in drawing units. Profiles provide the same methods.
Use `on(id, point)` to express a material point on a live body for a load,
a joint or a velocity reading. This needs no drawing. Each mounted view
can project the same mark through `metres` and place its own artwork.
`world(point, pose)` takes the material point and the body's origin in
world metres with its angle in radians. `metres(point)` retains the local
frame for the inverse query. At the native boundary explicitly select
`profile.local(x, y)` when the two numbers are in that profile's body
coordinates. Another profile's local frame is distinct, even when it uses
the same sheet. See `example/mark.ts` and `example/rapier-mark.ts`.

Keep the returned point for a round trip through `metres` and `material`.
As with cut intersections, a copy of just the two numbers can round a
seam point onto a different face. Starting from native coordinates with
`local` uses the supplied precision.

## Let an assembly rest

When the last moving body sleeps, its pose, membership and outstanding
observations stay available. Inspect `world.inspect()` for the installed
receiver and its trigger. With no trigger or other scheduled work,
`world.time.wake` is absent. An unread contact, a change of paint and
an unchanged rotation need no timer. An accepted membership change
requests a solve even when the shape happens to match the previous one.

In `example/rapier-rest.ts`, a supported box sleeps on tick 114. Advancing
360000 more ticks leaves all 58 contact events unread and requires zero
solver calls. A free body at the top of a flight still needs gravity.

Removing a support can leave the native active list empty until the next
step. Use the clock’s wake request after the edit. In
`example/rapier-support.ts` the host timer fires 10 ms after the floor
is removed or lowered. After twelve intervals the box is 73.5 mm lower.
The other box on a separate floor stays asleep. A refused change leaves
both supports intact even when the second box is struck.

In `example/rapier-wake.ts` a point impulse starts at the end of a quiet
span. Use `playback` in `example/host.ts` to account for elapsed host time
before submitting an input or changing speed. The cut part wakes on the
interval from tick 280 to 281. A falling neighbor can also wake it by
collision without an authored impulse.

## Change a physical assembly

Install `assembly(draft, R, { gravity, bodies })` in a timed world edit
and retain both returned bindings. The first reads the current frame
and accepts membership edits. The second owns the solve. Withdraw both
in one edit to end the entire assembly.

A body has a description key `id`, a position in world metres, an optional
angle in radians, a shape and fixed or dynamic motion. For a plate, supply
`{ kind: "plate", region, metresPerUnit }`. Its body origin is the material
centroid. A box supplies `{ kind: "box", halfWidth, halfHeight }` in metres.
Dynamic density is kg/m² and initial velocities are m/s.

In an accepted frame use `const id = frame.member(key)` at admission.
Retain that identity and use `frame.get(id)` for later poses. The lookup
function `frame.member` itself is stable across motion. Select it with
`Object.is` for a subscription interested only in membership. Resolving
the description key again selects the new occupant after replacement.

Submit `world.set(state, { kind: "replace", id, body })`, or use
`{ kind: "remove", id }` or `{ kind: "add", body }`. An edit can combine
the change with other writes. A change of membership stages an independent
native copy and copies the affected assembly's indexes. An ordinary step
shares those indexes. Retained frames remain readable after disposal.
A queued submission keeps its target until delivery. For example, submit a
load to B with `world.edit(d => d.submit(owner, "push", load, captureLoad))`.
You can replace A before delivery, even after a refused step. Replacing B
would strand the load, so that edit fails. After delivery you can replace B
and use the new identity for the next submission. See
`example/rapier-members.ts` for slot reuse and retry with zero elapsed time.

## Connect two moving bodies

Choose two members of the same assembly. Each anchor identifies its body
through `frame.local` and gives the offset from that body's origin in local
metres. For two bodies already moving side by side, admit a connection with
`world.set(state, { kind: "fasten", key, a, b, angle, contacts })`. The key
is a symbol. The angle is B's orientation relative to A in counterclockwise
radians. Set `contacts` to false to suppress collision response between
the two ends while connected.

To let the plates turn independently around the same point, use
`world.set(state, { kind: "pin", key, a, b, contacts })`. Both
anchors move with their bodies. A pin on a fixed bracket is stationary
because the bracket is stationary. The pin supplies no reference angle,
stop or drive.

The edit preserves both poses and velocities. Rapier reconciles the anchors
on its next step, even if the bodies were asleep. Read `frame.connection(key)`
for the accepted anchors, contact choice and the connection's own identity.
Select the lookup function `frame.connection` with `Object.is` to observe
connection changes independently of body membership or motion.
A required body cannot be removed or replaced alone. The same body may
participate in several independently authored connections.

To open one joint, retain its accepted `link = frame.connection(key)` and
use `world.set(state, { kind: "release", id: link.id })`. That revision
ends the connection at the current tick. Both bodies keep their motion,
including the velocity of any mark on either plate. A queued impulse
still belongs to its live body. In `example/rapier-release.ts` braking the
carriage from 4 to 2 m/s lets the released plate catch it. Their collision
then changes both speeds.

To retire one end in the same edit, use
`world.set(state, { kind: "release and remove", connection: link.id, id })`.
The body must be an endpoint of this connection and free of any remaining
obligations. Either both changes take effect or the connection and both
bodies remain live. A new mount under the same key gets its own identity.
In `example/rapier-carriage.ts` the surviving pair receives its pending
push once, even after a late refusal. `example/rapier-bracket.ts` releases
one of two sleeping signs after an hour of simulation rest. Only that sign
starts falling. In `example/rapier-suppression.ts` two overlapping bodies
regain contact when their last suppressing link opens. Their contacts with
the floor continue throughout.

Pass a distinct `const solver = Symbol()` in each assembly description to
catch edits and connections across known solvers in TypeScript. A live
body identity comes from the lookup or the pose. A description key and
a connection identity cannot stand in for a body. The numerical owner
also resolves both live identities at admission, including for dynamic
lookups and assemblies created without a type label. See
`example/rapier-join.ts` for the two-solver trial and
`example/rapier-carriage.ts` for a moving carriage with two mounts.

### Strike the connected pair

Run `npm --prefix packages/motion-v2 --offline test` in the checkout.
In `example/rapier-fixed.ts` two 1 kg squares meet at a corner. About
that corner their combined inertia is 4/3 kg m². A +2 N s impulse along
Y at (1, 0.5) m adds 2 N m s of angular momentum. The centre travels
at 1 m/s and both squares turn at 1.5 rad/s. The example measures
both centres, spin and the distance between the two anchor readings.
It repeats after a quarter-turn of the experiment and reduces the
interval from 10 ms to 1 ms.

Change only the connection to a pin. The same initial centre velocities
now come with opposite spins, approaching −1.5 and +4.5 rad/s. After
100 ms the relative angle has grown to about 0.57 rad. In
`example/rapier-pin.ts` a sign turns under gravity when hung off centre.
Starting with its centre below the pin lets it settle and wait for an
impulse while an adjacent sign stays asleep.

The second arrangement in `example/rapier-mount.ts` fixes a sign to a
bracket. Here the sign itself starts a quarter-turn from its support.
The attachment must preserve that difference both under gravity and
after a strike. In `example/rapier-mount-retry.ts`, failure to read a
new pose or rejection by a later consumer leaves the last accepted
pair and the pending strike available for retry.

### Watch Sun & Tide

Run `npm --prefix packages/motion-v2 run demo` and open
[Sun & Tide](http://127.0.0.1:4173/duet.html). The camera follows the
plates. Each grid square spans one metre. Compare **Free flight** with
**Pinned flight** under the same strike. Choose **Swinging sign** to
see gravity turn the sun around a stationary pin. In either flight, hide the
rivet and let the plates turn together. Press **Release** to let them fly
apart. Try it while the view is detached, then reattach. **Launch again**
starts a fresh pair. Choose **Wall sign** while detached.
Let the sign settle, then strike it and reattach. The two orientations
stay a quarter turn apart. The same stamped readings drive the display
and the headless checks in `example/rapier-corner-windows.ts`.

## Apply an impulse at a point

The second binding from `assembly` receives a `BodyImpulse`. Read the
body's live `id` with `frame.member(key)`. Supply `target: { id, accepts:
"N s" }`, the two world-axis components in N s, and a point in metres.
Use `frame: "world"` on the point to hold it fixed or `frame: {local: id}`
to carry the offset from the body's centre. The load example in
`example/rapier-impulse.ts` submits a mark and then calls
`world.set(state, { kind: "rotate", id, angle: Math.PI / 2 })` to set an
absolute angle in radians. The pending local mark turns with the body.
A rotation preserves the membership lookup and stages a private native
copy. The next interval uses the accepted starting pose.

For any receiver, `validateSubmission(value)` can reject a quantity on
its own. A rule that depends on an editable output instead declares
`validateSubmission: { output: 0, check(value, proposed) { … } }`.
The index selects one destination even when the rule itself is callable.
Its check must accept the full reading type, including any initial value. The rule sees that proposed reading
when admitting an input and when editing the selected output while
the input is pending. Throw to refuse the edit. Ordinary reduction needs
only `receive`. See `example/submit.ts` for unrelated storage and direct use.

When direct submissions can exclude one another, `submissionKey(value)`
returns a stable symbol or object identifying the exclusive operation.
Its scope is one receiver's outstanding direct inputs, including other
submissions in the edit. Returning `undefined` leaves the input unkeyed.
An accepted step consumes the keys along with the inputs. A consequence
can then queue a new input under the same key for the next interval.
The receiver's `receive` operation still decides whether the complete
batch, including contributions from calculations, can run.

### Measure stretch and apply a spring

`measureAxial(a, b, restLength)` takes two world points with velocities
and a rest length in metres. Read `extension` for a meter or
`separationSpeed` for the signed rate along A to B. Coincident ends
have no axis. `springTension(reading, { stiffness, damping })` adds
the signed elastic and damping terms. Positive tension pulls the ends
together. A compressed spring can push. See [the meter](example/axial.ts).

In the Rapier entry point use `springForces(frame, a, b, material)`
with two local anchors on live bodies. Material supplies `restLength`,
`stiffness` in N/m and `damping` in N s/m. The result includes the
reading, tension and opposing point forces `a` and `b`. Send each
dynamic body's force to the assembly once per interval. A sustained
nonzero contribution repeats even when the reading is unchanged. Skip a
zero contribution until an input changes. Keep a fixed
end's force as a reaction reading. The receiver accounts for each moment.
See [the driven and free pairs](example/rapier-axial.ts).

### Attach a compliant path

Use `attachSpring(world, state, port, { source, a, b, material })` from
the Rapier entry point. Supply the state and load port of one assembly,
two local marks from distinct admitted bodies and the same material as
`springForces` with a positive rest length. The link captures the material
and keeps both endpoints live. Pass a point from `plateFrame(...).on` to
retain its material mark. A fixed end supplies a reaction without receiving
a second load.

Call `link.read()` after acceptance. Its `state`
includes both poses, marks, strain and stored energy, even immediately
after a pose edit. The latest measured interval,
`last`, retains its own `start` and `end`, signed work into the path from actual
anchor travel, and damping based on the start rate. The residual is work
minus stored energy change and damping. It includes time discretization
and the difference between a rotating arm and its start tangent.
Use `current(link.history, h => h.last, Object.is)` for a timed consumer
of measured steps. Check the interval date when a path has been asleep.

Call `link.withdraw(draft)` in the same edit that opens its material
bond. The endpoints keep their accepted motion. See
[parallel strips and a loaded membrane](example/rapier-elastic.ts).

### Pay for a fracture from measured opening

Use `fracturePlane({ width, thickness, strength, toughness })` with metres,
Pa and J/m². The two walls have one fracture area. For example, a 10 mm
wide seam through 1 mm stock at 28 kPa and 0.45 J/m² needs 0.28 N and
4.5 µJ. Supply `fracture: { bond, plane }` on a spring to add a tensile
slider in parallel. At the start of a step with positive separation speed
and spring plus dashpot tension at or above strength, the pair also
resists opening with the plane's threshold force.

The dated step's `deposit` credits only positive travel against that
resistance along the start axis. Subtract this amount as well as damping
and the change in stored energy to find the numerical residual. A step
that reverses can have a signed residual even with no deposit.

Each link accumulates delivered joules on its measured bond.
Use `followFracture(draft, link, (balance, edit) => ...)` from the Rapier
entry point before loading a breakable path. Publish the
balance and connectivity changes in that edit. The balance carries the
accepted interval of the payment. The operation selects
the current interval and withdraws
itself and the link together when the bond opens. To calculate a proposal
separately, start with `damageHistory(bond)` and call
`step.deposit?.propose(previous)`. Repeated delivery against the updated
history returns no proposal. When the bond opens, account for the
cumulative fracture work spent, any surplus and the remaining elastic
energy released at withdrawal. These last two quantities are reported
separately and impart no automatic kick. Keep the other paths until each
opens. For the path whose opening disconnects the carrier, supply
`fracture: { bond, plane, separate: onCarrier(id, division) }`. The assembly
tests the actual end poses before replacing the plate. The payment,
withdrawal, graph edit and successors publish together. The [solid and perforated plate tests](example/rapier-fracture-work.ts)
follow the pieces through their next collision.

### Wait for a clear departure

From the Rapier entry point create `new Departure(connection, part, kick)`
with an admitted joint, the departing body ID and optional world components
`x` and `y` in N s. Keep the ticket. Use
`releaseWhenClear(world, state, port, ticket, clear, publish)`, where
`clear` is a timed boolean selection such as the permission to traverse
a measured footprint. The response waits while the selection is false.
Use the returned `withdraw(draft)` to cancel a pending request.
Only this installation can consume its clearance. Two requests on the
same joint conflict until you withdraw one. Tickets are not point loads
and cannot be submitted directly.

At the start of the cleared interval the joint opens before integration.
At that point the part takes the kick and a free support takes its opposite
at the same world location. A fixed support records its share as a world
reaction. Omitting the kick leaves both velocities unchanged at release.
For a continuous force through the joined interval, use
`actuation(force, connection)` instead.

Use `frame.openings.get(ticket)` for one result or iterate
`frame.openings` for the interval's receipts. Each retains
the ticket, material mark if supplied, world point, initial point velocity
and both signed impulses with moments about their respective mass centres.
The optional `publish(receipt, edit)` can retain that evidence with the
change. Refusal leaves the joint, motion and pending request intact.
See [two shutters and a moving release](example/rapier-departure.ts).

### Force duration

Use `captureLoad` from the Rapier entry point to retain a point load
including its local identity. A `BodyLoad` can also carry a `BodyForce`
with `"N"` on the target and both components. A submission supplies one
interval. An installed contributor requesting repetition can apply the
same force over many intervals. In `example/rapier-force.ts` a 4 N source
accelerates a 2 kg rectangle for 250 ms. The receiver adds force and
torque for each native step and clears both at its end. A single 1 N s
impulse gives the same final speed with a different path.

Use scales appropriate to Rapier's single precision. Resultant components,
moments and squared speeds must fit the native range. This includes the
velocity after the impulse, the force increment and their sum. A refused batch can be balanced
and retried before a tick is committed. A nonfinite velocity already
observed on the native body is a numerical fault. The fork retains its
own speed limits. At large world coordinates, short displacements can
round away even if the local moment is accurately represented.

### Combine independent loads

An authored `draft.submit` and a `draft.contribute` operation can target the
same binding. Give each its own source and application point. The moment
uses the offset from the body's centre to that point, with positive angles
counterclockwise. The receiver sums components and moments separately for
each member and unit before the native conversion. An interval with two
forces and two impulses on one member applies one resultant of each kind
and returns four individual transfers. See `example/rapier-couple.ts`.
If a later requirement refuses the interval, the next attempt retains
submitted data and evaluates computed loads from the new starting state.

In `example/rapier-steering-proof.ts`, a reserved seat and a separate
beacon drive their own moving bodies from the accepted start position.
Exchanging the goals changes the next steering forces while preserving
the current momentum. A second trial combines a steering force with a
pending coil force. Changing the goal after a refused solve gives both
named receipts on the next accepted interval. Try these controls in
[Glasswing · Redirect in flight](https://promptctl.github.io/cc-candybar/main/studies/glasswing/steering.html).

### Contact readings

The editable `assembly` produces an `AssemblyFrame`. Its `contacts` list
describes what Rapier reported in one interval. Each record gives the
admitted members `from` and `to` and that original `interval`. The smaller
`boxes` installation supplies just the pose contract `Frame`.

- `overlap` records the start of a sensor intersection. Add `sensor: true`
  to a body for a shape that reports entry without contact response.
- `contact` records a contact start without a reported force. Rapier can
  form a pair across a small positive separation.
- `solved` reports a fresh reaction. `began` says whether the pair also
  started in this interval. A supported body can receive a new reaction
  on every step before sleeping.

This is a list of reports, so a persistent intersection need not appear
again. A pair producing both a start and a reaction has one record.
Each patch normal points from the first member toward the second. For
normal (x, y), the positive tangent is (−y, x). Geometric `points` have
signed separation in metres and, on solved records only, normal and
tangential impulses in N s. A zero can be measured. Missing reactions
stay absent. The separate `solverPoints` are available world positions
in metres. Their indices need not match the geometric slots. See
`example/rapier-contact.ts` for a tilted landing and recovery.

One solved pair yields one transfer. Its `amount` is the same frozen
contact as the one in the frame. The world vector `impulse` sums the
normal and tangential contributions on `to`. The impulse on `from` is its
negative. There is no subsequent application. The reported sample gives
neither pressure nor a time within the interval. Configure `friction`
and `restitution` on a body and `solverIterations` on the assembly to
change the native solve. Omitting each setting keeps Rapier’s default.
See `example/rapier-exchange.ts` for the matched native runs.

### Read an impact later

Subscribe to the second binding returned by `assembly`. Each occurrence
carries the scalar kind of report at the interval end. After checking
`event.kind === "occurrence"`, call `contactOf(event)` from the Rapier
entry point. This returns that exact frozen sample, including when two
pairs at one tick produced the same label. Other producers yield
`undefined`. A fresh subscription begins with future events. An existing
cursor can read through retirement and disposal. See `example/rapier-events.ts`.

Other integrations can define `const samples = measurements(copy)` from the
main package and emit `samples.at(offset, payload, reading)`. Keep the same
definition to call `samples.read(event)` later. The capture operation must
detach the data from its provider and give each reader an independent
value. Deeply immutable readings can be shared. Only retained data travels
with the occurrence. For exact continuation of structured samples use
`measurements({exact: copy})` with data valid after the original world closes,
as in `example/unread.ts`. A live native solve
still requires its own continuation support.

### Position and velocity at a point

Use `worldPoint(pose, local)` from the main package to locate an anchor.
The pose supplies its body identity, centre and angle. The local point
names that same body through `frame.local`. Position needs no velocity,
native body or display. Use the original local offset when measuring
velocity or torque so a distant centre cannot round it away.

Use `pointVelocity(pose, point)` from the main package. A world point
uses the centre position. A body-local point in metres uses the matching
`id` and angle. Both use the centre velocity in m/s and spin in rad/s.
The returned `Velocity` has world components `xPerSecond` and `yPerSecond`.
For relative motion, evaluate both surfaces at one world point using
poses from the same accepted frame, then subtract. This gives the speed
at that instant. A solver's earlier contact sample may have a different
velocity. See `example/point-speed.ts` and `example/rapier-speed.ts`.

### Composite a painted edge

Use `straightInk` for an unscaled linear colour and `premultipliedInk`
for channels that already include opacity. `compositeInk` reads samples
from back to front. Each sample supplies its own coverage and clip result.
Coverage scales the premultiplied channels and opacity separately. If the
final opacity rounds to zero while a colour channel remains nonzero, the
operation rejects that unrepresentable transparent result.
The returned colour is premultiplied by the returned opacity. For an opaque
ground it can be encoded directly for display.

```ts
import { compositeInk, linearRGB, straightInk } from "@promptctl/candymotion";

const black = straightInk(linearRGB(0, 0, 0), 1);
const red = straightInk(linearRGB(1, 0, 0), 0.5);
const edge = compositeInk(black, [{ ink: red, coverage: 0.5, inside: true }]);
if (edge.colour.r !== 0.25 || edge.opacity !== 1) throw Error("edge");
```

See `example/composite-ink.ts` for reversed layers, transparent grounds,
clipping and equivalent premultiplied samples.

### Print the same measured ink in two windows

`example/rapier-proof-sheet.ts` mounts a mark on a moving plate and reads
one meter from its solved pose. Each window selects that reading and its
own camera and exposure. In `example/ink-exposure.ts`, two lamps contribute
one scene-linear red unit each. This print author adds them, applies the
window gain and maps the result with `x / (1 + x)`. Red is ⅔ at neutral
exposure and ½ one stop down. Lowering the gain leaves the meter at 2.

`example/proof-browser.ts` uses the same fitted ink for both projections.
It composites coverage in linear light and encodes the opaque result with
`colourTransform("srgb")`. After the live type changes, the proof can still
draw the original opening. Run `npm --prefix packages/motion-v2 test` with
Chrome available to see the measured bytes in the installed print readback.

### Choose a shadow budget per view

`example/shadow-budget.ts` uses one measured light scene with two retained
views. Its bounded view reserves the nominated moving spark and tests at most
seven other shadow paths. It counts the remaining light as unshadowed fill.
The exhaustive view and meter test every path. With only the nominee visible,
the 100-spark meter reads .01 W/m² and the bounded view shades at .93 W/m².
Use the exhaustive reading for measurements that depend on visibility.

The installed example reports source visits, occlusion work and the worst
swatch for 100 and 1,000 sparks. It also moves the nominee's shadow, pans the
bounded view, and resumes that view from the current scene after surface loss.

### Anchor a repeating stripe

`stripePhase` returns a repeating phase in [0, 1) along the x axis of
the supplied frame. Give a period in that frame's units. Use a world
point for a continuous grid, a projected pixel for a screen stripe, or
the original material point for a stripe carried through a cut. Pass the
points from placement or projection directly. Rebuilding them from the
displayed numbers can lose a fractional offset at a stripe boundary.

```ts
import { stripePhase, type Point } from "@promptctl/candymotion";

const phase = stripePhase(
  { frame: "world", x: 0, y: 0 },
  { unit: "m", value: 1 },
);
const mark: Point<"world"> = { frame: "world", x: -0.25, y: 0 };
if (phase(mark) !== 0.75) throw Error("phase");
```

See `example/stripe.ts` for translation, camera pan and cut correspondence.

### Fit ink to terminal cells

`fitCells` allocates graphemes to a cell grid while retaining UTF-16 source
ranges and actions. A font service receives the full text and returns measured
advances and ink patches. The layout clips those patches to the allocation
and preserves their artwork coordinates. Blank cells still have an allocation.

```ts
import { fitCells, type TerminalFont } from "@promptctl/candymotion";

const font: TerminalFont = {
  shape: (_text, clusters) => ({
    requestedFont: "space",
    ascent: 10,
    descent: 3,
    clusters: clusters.map(c => ({
      start: c.start, end: c.end, font: "space", advance: 8, patches: [],
    })),
  }),
};
const layout = fitCells(" ", [{ start: 0, end: 1, action: undefined }], {
  columns: 6, width: 8, height: 16, baseline: 12, cells: () => 1,
}, font);
layout.clusters[0]?.column;
```

See `example/terminal-cells.ts` for separate accent patches, source actions
and a cut vector seal. `example/terminal-browser.ts` measures and rasterizes
Space Grotesk (see `example/fonts/SPACE-GROTESK-LICENSE`) and uses Signal
Jie for 界. The original single-glyph fixture `example/fonts/signal-jie.woff2`
embeds the project’s MIT license. At 12 px its advance is 13 px in a 16 px
allocation. Retained ink still identifies the wide action after both faces retire.

### Repaint the changed part of a flat board

Use one `rasterSurface` per view. Each `RasterUpload` copies a byte plane
and its integer local bounds. A `retained` cache can own those uploads by
source and revision. Include every paint input in that revision. Call
`keep` with the remaining keys and release each departed upload with
`dispose`. Releases run synchronously. If one release fails, the cache
finishes the other releases and reports the failure. Revising a handle
in place requires its entry to survive the update. A picture can still
be displayed after its uploads retire.

Supply layers to `rasterPicture` in back-to-front order. The upload and
its ordered target regions share a destination. The integer clip uses
backing coordinates and excludes the right and bottom edges. Targets
describe continuous hit geometry across the clip, so two points inside
the same sampled pixel can hit different controls. A space or blocker
may have a target and an empty upload. A decorative layer needs no targets.
`over` blends opacity bytes. `replace nonzero` stamps sampled ink.

Pass `surface.read()` as the optional last argument to compare with
the displayed picture. `damage` encloses the old and new areas of changed
layers. `batches` counts actual blits there, including overlapping layers.
A changed image copies its previous backing plane once (`copiedBytes`).
Each call to `pixels()` returns its own copy for the caller. An action-only
change can reuse the entire image while carrying new targets.

Keep the ticket from `surface.submit(picture)`. The host calls
`complete(ticket)` on actual display or `discard(ticket)` if it abandons
that submission. Both flat and perspective surfaces use this convention.
`pick` uses the completed picture's desktop origin, scale and clip.
`invalidate()` retires the displayed and pending frames together.

See `example/retained-board.ts` for two independently scheduled views,
a wrapping edit, same-colour scrolling and separate per-view counts.
`example/raster-input.ts` changes the hit rules of a keyboard overlay
without repainting and tests translucency over a changed ground.

### Publish a completed refit

For changing layouts, give each layout its own `liveRefit<Ink>()`. Call
`begin()` to issue a request, then deliver the items and an ink capture function
to `finish(request, items, capture)`. `read().placements` holds the previous
complete fit during preparation and after a failure. A current request can be
retried after failure. After traversal and capture, `finish` publishes only if
its request is still current. A superseded completion returns `stale`.

Source symbols carry placement identity through changes in destination. A
removed source ends that placement's lifetime. Its captured ink remains
readable in `departed`. Action admission lives with the command. The snapshot
operations `beginRefit` and `finishRefit` calculate from supplied values and can
be used directly for artwork. See `example/refit.ts` for both uses.

### Operate a command without a picture

An action is a live world admission. A host routes keyboard and accessibility
input to that admission, and the engine can paint its name, availability, focus
and completion on any number of patches. A handler must finish its edit
synchronously. Returning a promise refuses the entire edit, including writes
before the first await. The host attempts an external effect once after
acceptance. A failed effect leaves that edit in place.

```ts
import { actionHost, createWorld, installAction } from "@promptctl/candymotion";

const world = createWorld(Symbol("queue"));
const counter = world.install({ id: Symbol(), initial: 0 });
if (counter.accepted) {
  const count = counter.result;
  const installed = world.edit(d => [installAction(d, {
    key: "send", name: "Send", available: true, effect: undefined,
    edit: draft => { draft.set(count, 1); },
  })]);
  if (installed.accepted) {
    const action = installed.result[0];
    const host = actionHost(world, () => {});
    host.key("Tab", [action]);
    host.key("Enter", [action]);
  }
}
```

See `example/action-life.ts` for retirement, key reuse, accessible activation
and an external failure after acceptance.

### Pick a command from a completed picture

Use `displayCommand` for a command without an argument or `displayAction` to
retain an argument with the displayed command. Put that value in the hit rule
of a picture. Submit the picture before drawing and complete its submission
when the host displays it. Resolve the incoming desktop point in logical
pixels with `pictureSurface.pick`. The picked action retains the command
admission and checks the current handler when delivered. Retiring the surface
or command prevents an earlier press from firing.

An argument contract must produce a detached copy or immutable value, including
when called with an already captured argument. Use a new action admission for
a different contract. See `example/displayed-input.ts` for the same held action
through redraw, a changed handler, and surface loss.

### Recover output after display loss

Share a `displayDevice` across the surfaces that use the same backend.
Concurrent `open` calls share acquisition. Each backend factory registers
its resources with `defer` as it acquires them. Both callers receive the
original cause if device acquisition fails. A surface failure ends its own
output. Device loss ends every output from that acquisition. Report either
loss through the corresponding factory's `lose`.

Give `open` a fresh tracker factory such as `() => pictureSurface(view)`.
Call `present` to prepare a captured picture and supply its native
submission. The backend calls `report.displayed()` when the frame actually
appears, or `report.discard()` when it will not appear. It returns
`{ lastUse }` to hold resources through the last backend use. For a
synchronous paint, call `report.displayed()` after the paint and return
`{ lastUse: undefined }`.

`read` and `pick` follow the actual display reports. `present` resolves
after the backend's last use and the display outcome. Its boolean tells
whether the frame ever held displayed authority. When a surface ends,
its hits expire immediately and pending frames lose their display
authority. Reopen a surface and sample the current accepted reading for
the new picture. Observe `ended` for the cause of a loss.

Custom trackers receive an `active` predicate in `pick`. Use it when
resolving the query and again when delivering any retained action.
Device loss ends every affected surface before tracker cleanup begins.

The installed test runs `example/display-recovery.ts` with one world and
two independent worlds, both disposal orders, and a deterministic host
clock for a delayed output handoff.

The installed `example/retained-display-recovery.ts` composes the same
device with both projected and retained raster output. A held raster press
refuses during device-wide teardown while the old upload remains live
through its final backend use.

### Repeatable member draws

Run `npm run check:motion` from the repository root for the installed
[flaw and delay example](example/member-draw.ts) and the [two release populations](example/rapier-draw-cost.ts).
A static stock needs only a scope, an authored key and distinct member names.
Obtain a member from the stock that will sample it. Its draw is in [0, 1).
Use `installSampleStock` in a timed edit to replace membership through the
returned receiver. Removing a member retires its handle. A later admission
under that name starts a new lifetime. Old readings describe history.

Install `drawEvents` per independent event. Submit true once per occurrence.
The first emitted ordinal is zero. Each accepted batch publishes every
ordinal in order and the new total. Use the event name and ordinal with
any member, even when no material or view exists.

The stable, noncryptographic format is FNV-1a 32 followed by MurmurHash3
fmix32, divided unsigned by 2³². Feed the seed, stock key, member name,
zero-based birth number, event name and zero-based occurrence in order.
Each field starts with a one-byte tag. Tag 1 precedes a uint32 seed,
2 precedes a uint32 code unit count and UTF-16 string, and 3 precedes
a uint64 nonnegative safe integer. All numbers and code units are
little-endian. Seed 813, plate, a, 0, strike, 0 yields 0x311e8542 / 2³².

### Partition stock at measured sites

Pass a Region and an iterable of sites with distinct symbol IDs and material
points to `partitionAtSites`. Each returned cell associates the captured site
with its connected parts and inherited source wall spans. A site beyond the
stock may have no parts. Use `owners(point)` for all nearest IDs on material,
including ties. A hole has no owner. When multiple parts exist, pass the
issued `division` to `onCarrier`. Each fresh seam has two adjacent parts.
`comparisons` counts the site pairs tested during construction.

The [installed coverage example](example/site-cells.ts) moves one site,
places the source at a large offset and divides a notch through its tip.
Run it with `npm run check:motion` from the repository root.
