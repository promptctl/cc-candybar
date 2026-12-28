// Proposed authoring vocabulary. Type-check only. All providers and world operations are declarations.
// The names illustrate the contracts. No particular constructor syntax is required.

// [LAW:types-are-the-program] Value meaning includes its unit, frame and subject.
declare const meaning: unique symbol
type Quantity<K> = number & { readonly [meaning]: K }
type Time = Quantity<'simulation tick'>
type Brightness = Quantity<'visual brightness'>
type Impulse = Quantity<'N s'>
type Point<F> = Readonly<{ frame: F, x: number, y: number }>
type Speed<F> = Readonly<{ frame: F, xPerSecond: number, yPerSecond: number }>

// [LAW:one-way-deps] A domain describes the minimum capability it consumes.
type Field<F, V> = { readonly sample: (at: Point<F>, time: Time) => V }
type Receiver<Q> = { readonly receive: (amount: Q) => Contribution<Q> }
type Contribution<Q> = { readonly [meaning]: ['contribution', Q] }
type Transfer<Q> = { readonly [meaning]: ['transfer', Q] }
declare function exchange<Q>(amount: Q, source: Receiver<NoInfer<Q>>, destination: Receiver<NoInfer<Q>>): Transfer<Q>

type Air = Field<'world', Speed<'world'>>
type Motion = { readonly position: Point<'world'>, readonly velocity: Speed<'world'> }
type Operation<I, O> = (input: I) => O
type DragInputs = { readonly motion: Motion, readonly wind: Air, readonly time: Time, readonly duration: Quantity<'simulation s'> }

declare const drag: Operation<DragInputs, Impulse>
declare const dust: Motion
declare const ember: Motion
declare const prescribed: Air
declare const atmosphere: Air & Receiver<Impulse>
declare const particle: Receiver<Impulse>
declare const now: Time, duration: Quantity<'simulation s'>
declare const pixel: Point<'screen'>

const push = drag({ motion: dust, wind: prescribed, time: now, duration })
const reaction = drag({ motion: ember, wind: atmosphere, time: now, duration })
particle.receive(push)
exchange(reaction, atmosphere, particle)
// @ts-expect-error Prescribed velocity has no receiving endpoint.
exchange(push, prescribed, particle)
// @ts-expect-error A point on a display needs a mapping.
prescribed.sample(pixel, now)

// [LAW:effects-at-boundaries] A presenter can draw the same burst from a cue or an observed contact.
declare const brightness: Brightness
declare function drawSparks(at: Point<'world'>, intensity: Brightness): void
declare const cue: Point<'world'>
type Contact = Readonly<{ at: Point<'world'> }>
declare const scrape: Contact
type SolvedImpact = Contact & { readonly impulse: Impulse }
declare const solved: SolvedImpact
declare function measureImpact(hit: SolvedImpact): Impulse
measureImpact(solved)
// @ts-expect-error A contact location alone does not establish a solved impulse.
measureImpact(scrape)
drawSparks(cue, brightness)
drawSparks(scrape.at, brightness)
// @ts-expect-error Brightness cannot act as a physical impulse.
particle.receive(brightness)
// @ts-expect-error Mechanical impulse requires an explicit appearance mapping.
drawSparks(cue, push)

// [LAW:composability] The same cut supplies source samples for ink and possible survivors for anchors.
type Attribute<R, D, V> = { readonly [meaning]: ['attribute', R, D, V] }
type Matches<T> =
  | { readonly kind: 'missing' }
  | { readonly kind: 'unique', readonly value: T }
  | { readonly kind: 'shared', readonly choices: readonly [T, T, ...T[]] }
// Two sides of a cut can share coordinates while addressing distinct faces.
type SurfacePoint<R> = Readonly<{ face: { readonly [meaning]: ['face', R] }, local: Point<R> }>
type Partition<S, R> = {
  readonly sourceAt: Operation<SurfacePoint<R>, SurfacePoint<S> | 'new surface'>
  readonly survivors: Operation<SurfacePoint<S>, Matches<SurfacePoint<R>>>
}
declare const sheet: unique symbol, pieces: unique symbol
declare const partition: Partition<typeof sheet, typeof pieces>
declare const anchor: SurfacePoint<typeof sheet>, fragmentPoint: SurfacePoint<typeof pieces>
declare const ink: Attribute<typeof sheet, 'corner', Point<'artwork'>>
declare const faceInk: Attribute<typeof sheet, 'face', Point<'artwork'>>
declare function sampleInk(data: typeof ink, at: SurfacePoint<typeof sheet>): Point<'artwork'>
declare function attach(at: SurfacePoint<typeof pieces>): void

// @ts-expect-error Coordinates alone cannot distinguish the faces on a seam.
partition.sourceAt(fragmentPoint.local)
const original = partition.sourceAt(fragmentPoint)
// @ts-expect-error A newly exposed surface has no source ink.
sampleInk(ink, original)
if (original !== 'new surface') {
  sampleInk(ink, original)
  // @ts-expect-error A face value cannot supply separate coordinates for each corner.
  sampleInk(faceInk, original)
}
const survivors = partition.survivors(anchor)
if (survivors.kind === 'unique') attach(survivors.value)
// @ts-expect-error A cut can leave zero or several matches.
attach(survivors.value)
// @ts-expect-error Sampling captured ink needs source coordinates.
sampleInk(ink, fragmentPoint)

// [LAW:no-ambient-temporal-coupling] A fade samples presentation time without integrating the world.
declare const elapsed: Quantity<'presentation ms'>
declare const fade: Operation<typeof elapsed, Brightness>
drawSparks(cue, fade(elapsed))
// @ts-expect-error A simulation tick is not elapsed presentation time.
fade(now)

// [LAW:parse-dont-validate] A description is reusable. Only admission produces live references.
declare const scope: unique symbol
declare const subject: unique symbol
type Reference<W, K> = { readonly [scope]: W, readonly [subject]: K }
type Description<K> = { readonly [meaning]: ['description', K] }
type Edit<W, R> = { readonly [scope]: W, readonly [meaning]: ['edit', R] }
type Outcome<R> =
  | { readonly accepted: true, readonly result: R, readonly revision: number }
  | { readonly accepted: false, readonly cause: string, readonly requirement: string }

type Reading<W, T> = { readonly [scope]: W, readonly [meaning]: ['reading', T] }
type Events<W, T> = { readonly [scope]: W, readonly [meaning]: ['events', T] }
type Occurrence<T> = Readonly<{ revision: number, sequence: number, time: Time, value: T }>
type Observer<W> = {
  readonly read: <T>(value: Reading<W, T>) => Outcome<T>
  readonly subscribe: <T>(events: Events<W, T>, accept: (event: Occurrence<T>) => void) => () => void
}
type World<W> = Observer<W> & {
  readonly install: <K>(value: Description<K>) => Outcome<Reference<W, K>>
  readonly edit: <R>(value: Edit<W, R>) => Outcome<R>
  readonly withdraw: <K>(target: Reference<W, K>) => Edit<W, void>
}

declare const first: unique symbol, second: unique symbol
type Here = typeof first
declare const world: World<Here>, other: World<typeof second>
declare const drawing: Observer<Here>
type Actuated = { readonly actuation: 'motor' }
declare const strip: Description<'sheet'>
declare const hinge: Reference<Here, { readonly kind: 'hinge' } & Actuated>
declare const freeHinge: Reference<Here, { readonly kind: 'hinge' }>
declare const spring: Reference<Here, 'spring'>
declare const release: Edit<Here, void>
declare const broken: Events<Here, 'broken'>
declare const pose: Reading<Here, Point<'world'>>
declare function drive(target: Reference<Here, Actuated>): Edit<Here, void>

const installed = world.install(strip)
other.install(strip)
if (installed.accepted) {
  world.withdraw(installed.result)
  // @ts-expect-error Only the admitting world can resolve this live reference.
  other.withdraw(installed.result)
}
// @ts-expect-error A rejected installation has no live result.
world.withdraw(installed.result)
// @ts-expect-error A visual burst cannot be submitted as a physical change.
world.edit(drawSparks(cue, brightness))
world.edit(drive(hinge))
// @ts-expect-error A hinge alone supplies no motor.
drive(freeHinge)
// @ts-expect-error This spring provides no actuation.
drive(spring)
world.edit(release)
drawing.read(pose)
// @ts-expect-error A view receives no edit authority.
drawing.edit(release)
// @ts-expect-error Reading a current value cannot consume an occurrence.
drawing.read(broken)

// [LAW:effects-at-boundaries] A displayed hit must resolve to the same live admission before dispatch.
type Hit<W> = Readonly<{ view: Reference<W, 'view'>, frame: number, target: Reference<W, 'admission'> }>
declare const hit: Hit<Here>
declare function resolveAction(displayed: Hit<Here>): Outcome<() => void>
const action = resolveAction(hit)
if (action.accepted) action.result()
// @ts-expect-error A repeated application key carries no evidence of the presented admission.
resolveAction('publish')
// @ts-expect-error A retired target has no callable result.
action.result()

// [LAW:types-are-the-program] Reservation establishes an assignment. Contact and attachment are separate facts.
declare const claimed: Reference<Here, 'claim'>
declare function approach(pair: Reference<Here, 'claim'>): Edit<Here, void>
declare function pullJoint(pair: Reference<Here, 'joint'>): Edit<Here, void>
world.edit(approach(claimed))
// @ts-expect-error A reservation alone cannot carry a mechanical load.
pullJoint(claimed)

// [LAW:dataflow-not-control-flow] Current and accepted inputs are different declarations.
type Accepted<T> = { readonly [meaning]: ['accepted', T] }
type Current<T> = { readonly [meaning]: ['current', T] }
type Input<T> = Accepted<T> | Current<T>
type Inputs<I> = { readonly [P in keyof I]: Input<I[P]> }
declare function evaluate<I, O>(op: Operation<I, O>, inputs: Inputs<NoInfer<I>>): Current<O>
declare const bindings: Inputs<DragInputs>

const impulse = evaluate(drag, bindings)
// @ts-expect-error A current result cannot break a cycle by pretending to be a previous input.
const previous: Accepted<Impulse> = impulse
// [LAW:composability] An independent author can supply a load through an ordinary mechanical input.
type PressureInputs = {
  readonly surface: { readonly at: Point<'world'>, readonly projectedArea: Quantity<'m²'> }
  readonly intensity: Quantity<'W/m²'>
}
type Load = { readonly at: Point<'world'>, readonly x: Quantity<'N'>, readonly y: Quantity<'N'> }
declare const radiationPressure: Operation<PressureInputs, Load>
declare const plate: Inputs<PressureInputs>, flake: Inputs<PressureInputs>
declare const plateBody: Reference<Here, Receiver<Load>>, flakeBody: Reference<Here, Receiver<Load>>
declare function apply<Q>(to: Reference<Here, Receiver<Q>>, input: Current<NoInfer<Q>>): Edit<Here, void>
declare function together<W>(first: Edit<W, void>, second: Edit<NoInfer<W>, void>): Edit<W, void>

const onPlate = apply(plateBody, evaluate(radiationPressure, plate))
const onFlake = apply(flakeBody, evaluate(radiationPressure, flake))
world.edit(together(onPlate, onFlake))
// @ts-expect-error An impulse cannot be integrated again as a force.
apply(plateBody, impulse)
// @ts-expect-error A position alone supplies no projected area.
evaluate(radiationPressure, { surface: bindings.motion, intensity: plate.intensity })

// [LAW:no-ambient-temporal-coupling] A computation can report several needs or an empty set.
type Need<D> = { readonly cause: string } & (
  | { readonly kind: 'advance' }
  | { readonly kind: 'at', readonly tick: Time }
  | { readonly kind: 'change', readonly input: D }
)
type Evolution<S, I, O> = (prior: S, input: I, interval: readonly [Time, Time]) =>
  Readonly<{ next: S, output: O, needs: readonly Need<keyof I>[] }>
declare const deadline: Time
const waiting: readonly Need<keyof DragInputs>[] = [
  { kind: 'at', tick: deadline, cause: 'stop emission' },
  { kind: 'change', input: 'wind', cause: 'reconsider drag' }
]
// @ts-expect-error A time-based wake must say when.
const missingTime: Need<'wind'> = { kind: 'at', cause: 'stop emission' }
