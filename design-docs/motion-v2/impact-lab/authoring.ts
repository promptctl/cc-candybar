// Proposed calls only. Import the vocabulary from the packed library.
// Replace declarations with installed exports as the individual tickets land.
import type {
  Division,
  Field,
  Flight,
  GrainEdit,
  GrainId,
  Launch,
  Lifetime,
  Outcome,
  Point,
  Polyline,
  Quantity,
  Reference,
  Region,
  Velocity,
  createTimedWorld,
} from "@promptctl/candymotion"
import type { BodyId, Separation } from "@promptctl/candymotion/rapier"

type World<W extends symbol> = ReturnType<typeof createTimedWorld<W>>
type Source = Point<"world"> | Polyline<"world">
type Spray<F extends "world" | "local"> = {
  speed: Quantity<"m/s">
  halfAngle: Quantity<"rad">
  aim: F
  direction: readonly [number, number]
}
type Mass = Quantity<"kg">
type Rate = Quantity<"1/s">
type Wind = Field<Velocity | undefined>
type Stream = { setRate(rate: Rate): Outcome<void>; stop(): Outcome<void> }

// [LAW:types-are-the-program] An ordinary launch needs no inertial properties.
// A hard contact has one mass source for every participant.
declare const owner: unique symbol, inertia: unique symbol
interface Population<W extends symbol, P extends symbol> {
  readonly [owner]: P
  readonly state: Reference<W, Flight<P>, GrainEdit<P, Launch>>
}
interface Inertial<W extends symbol, P extends symbol> extends Population<W, P> {
  readonly [inertia]: P
}
declare function withMass<W extends symbol, P extends symbol>(
  grains: Population<W, P>,
  mass: Mass | ((id: GrainId<P>) => Mass),
): Outcome<Inertial<W, P>>
interface Emitter<W extends symbol, P extends symbol> {
  readonly grains: Population<W, P>
  emit(at: Source, count: number, spray?: Spray<"world">): Outcome<Lifetime<W>>
  stream(at: Source, rate: Rate, spray?: Spray<"world">): Outcome<Stream>
}
declare function emitter<W extends symbol>(w: World<W>): Outcome<Emitter<W, symbol>>
declare function emitter<W extends symbol, P extends symbol>(
  w: World<W>,
  into: Population<NoInfer<W>, P>,
): Outcome<Emitter<W, P>>
interface Mounted<W extends symbol> {
  emit(
    at: Point<{ readonly local: BodyId }>,
    count: number,
    spray: Spray<"world" | "local">,
  ): Outcome<Lifetime<W>>
  stream(
    at: Point<{ readonly local: BodyId }>,
    rate: Rate,
    spray: Spray<"world" | "local">,
  ): Outcome<Stream>
}
declare function discs<W extends symbol, P extends symbol>(
  w: World<W>,
  grains: Inertial<NoInfer<W>, P>,
  properties: { radius: Quantity<"m">; restitution: number },
): Outcome<Lifetime<W>>
declare function cohesion<W extends symbol, P extends symbol>(
  w: World<W>,
  grains: Inertial<NoInfer<W>, P>,
  law: {
    spacing: Quantity<"m">
    reach: Quantity<"m">
    pull: Quantity<"N/m">
    push: Quantity<"N/m">
    damping: Quantity<"N s/m">
  },
): Outcome<Lifetime<W>>
declare function wind<W extends symbol, P extends symbol>(
  w: World<W>,
  grains: Inertial<NoInfer<W>, P>,
  fields: readonly Wind[],
  drag: Quantity<"kg/s">,
): Outcome<Lifetime<W>>

// A complete preview is reusable. The live carrier binding is not.
declare function preview<S extends symbol>(
  source: Region<S>,
  strike: Point<NoInfer<S>>,
  layout?: { through: readonly [number, number] } | { cross: readonly [number, number] },
): Division<S> | undefined
interface Plate<W extends symbol, S extends symbol> {
  readonly body: BodyId
  separate(cut: Division<S> | Point<S>): Outcome<Separation<S>>
  breakOnImpact(rating: Quantity<"N s">): Outcome<Lifetime<W>>
}

declare const scope: unique symbol, silk: unique symbol
declare const press: Plate<typeof scope, typeof silk>, cloth: Region<typeof silk>, ink: Point<typeof silk>
declare const w: World<typeof scope>,
  origin: Point<"world">,
  fan: Wind,
  incoming: Population<typeof scope, symbol>
declare const sparks: Emitter<typeof scope, symbol>, nozzle: Mounted<typeof scope>

const pattern = preview(cloth, ink)
if (pattern) press.separate(pattern)
press.separate(ink)
press.breakOnImpact({ unit: "N s", value: 2 })
emitter(w)
emitter(w, incoming)
sparks.emit(origin, 12)
sparks.stream(origin, { unit: "1/s", value: 25 })
nozzle.emit({ frame: { local: press.body }, x: 0.5, y: 0 }, 3, {
  speed: { unit: "m/s", value: 2 },
  halfAngle: { unit: "rad", value: Math.PI / 6 },
  aim: "local",
  direction: [1, 0],
})
const grains = withMass(incoming, { unit: "kg", value: 1 })
if (grains.accepted) {
  discs(w, grains.result, { radius: { unit: "m", value: 0.1 }, restitution: 0.5 })
  wind(w, grains.result, [fan], { unit: "kg/s", value: 1 })
  cohesion(w, grains.result, {
    spacing: { unit: "m", value: 1 },
    reach: { unit: "m", value: 2 },
    pull: { unit: "N/m", value: 4 },
    push: { unit: "N/m", value: 4 },
    damping: { unit: "N s/m", value: 2 },
  })
}
// @ts-expect-error a flight without mass cannot supply a contact impulse
discs(w, incoming, { radius: { unit: "m", value: 0.1 }, restitution: 0.5 })
// @ts-expect-error artwork coordinates need a placement
sparks.emit(ink, 12)
// @ts-expect-error rating measures impulse
press.breakOnImpact({ unit: "N", value: 2 })
// @ts-expect-error requested count per second
sparks.stream(origin, { unit: "s", value: 25 })
// @ts-expect-error the strike belongs in this region's material frame
preview(cloth, origin)
declare const bound: Separation<typeof silk>
// @ts-expect-error a bound separation is specific to one admitted carrier
press.separate(bound)
