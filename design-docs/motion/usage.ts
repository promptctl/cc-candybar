// Design examples only. Type-check with the command in production-api.md.
// The declarations below describe the proposed calls. There is no runtime here.
export {}

// An existing button. Keep its DOM node, focus order, click handler and layout.
function moveButton(button: HTMLButtonElement, device: Device) {
  const row = button.parentElement
  if (!row) throw Error("Mount the button in its row first")
  const layout = elements(row)
  const build = place("build")
  const unbind = layout.bind(build, button)
  const world = motion(layout, device)
  world.use(follow(build), grab(build))
  return () => { world.dispose(); unbind() }
}

// Run this on a host replacement. Each invocation gets its own causal markers.
function change({ leaving, arriving }: Replacement) {
  const exit = shatter(leaving, { front: "left-to-right", speed: 0.5 })
  return [
    exit,
    after(exit.lastBreak, assemble(arriving, { supply: "new" }), scramble(arriving))
  ]
}

function singleChanges(w: World) {
  w.exit("notice", old => [shatter(old, { front: "left-to-right", speed: 1 })])
  w.enter("notice", next => [assemble(next, { supply: "new" })])
}

function monitor(strip: Strip, panel: HTMLElement, device: Device, fill: Reading<number>, renderer: Reading<string>) {
  const meter = place("context"), tag = place("badge"), pin = place("hook")
  const bumps = events<Vec>()
  const linked = signal(true)

  function equip(layout: Layout) {
    const w = motion(layout, device)
    w.use(follow(meter), grab(meter), vessel(meter, { fill }), solid(tag), grab(tag),
      hold(pin), lamp(pin), kick(meter, bumps))
    w.select(linked, on => on ? [cord(pin, tag)] : [])
    w.replace("bar", change)
    return w
  }

  // RichJS associates the same keys with its fitted runs. A React callback
  // ref binds the already rendered node and returns its own cleanup.
  const group = { name: "bar", selection: renderer }
  const html = elements(panel, group)
  const a = equip(rich(strip, group)), b = equip(html)
  const ref = (key: Place) => (node: HTMLElement) => html.bind(key, node)
  return {
    meterRef: ref(meter), hookRef: ref(pin), badgeRef: ref(tag),
    release: () => linked.set(false),
    doubleTap() { bumps.emit([0.06, 0]); bumps.emit([0.06, 0]) },
    close() { a.dispose(); b.dispose() }
  }
}

function dashboard(strip: Strip, panel: HTMLElement, device: Device, store: Store) {
  return monitor(strip, panel, device,
    observe(() => store.used / store.capacity), observe(() => store.renderer))
}

// A network queue. The adapter maps observed backlog to the gate's layout target.
function queue(w: World, sent: Stream<Launch>, delayed: Stream<Launch>) {
  const flow = air()
  const a = population({ mass: 8e-7, area: 1e-4, drag: 1.2 })
  const b = population({ mass: 9e-6, area: 3e-5, drag: 0.9 })
  w.use(flow, a, b)
  const sender = w.use(emit(place("out"), a, sent), emit(place("retry"), b, delayed))
  const wind = w.use(expose(a, flow, drag), expose(b, flow, drag))
  const gate = place("backlog")
  w.use(follow(gate), grab(gate), expose(gate, flow, drag))
  return {
    stopLaunching: () => sender.remove(),
    stopCoupling: () => wind.remove(),
    backlogWake() {
      const picture = w.presentation.get()
      if (picture.state === "current") return picture.frame.read(velocity(flow, [0.3, 0.1]))
    }
  }
}

// Contributor example. A second law can use exactly the same ports.
// [LAW:one-source-of-truth] Submit one force on the face. The exchange
// owner applies the reaction to the sampled cells and measures the work.
const drag: Exchange<Area, Gas> = {
  response(area, gas) {
    const [u, v] = gas.velocity, [x, y] = area.velocity
    // SI units. The steepest velocity derivative bounds explicit coupling.
    const gain = gas.density * area.projected * area.drag * Math.hypot(u-x, v-y)
    return { force: [gain * (u-x) / 2, gain * (v-y) / 2], slope: gain }
  }
}

// Checked vocabulary. An adapter gives the host its own native entry point.
// [LAW:types-are-the-program] A placement can recur. Only one particular
// handoff has a departing and an arriving impression.
type Vec = readonly [number, number]
type Stop = () => void
declare const role: unique symbol
type Token<K extends string> = { readonly [role]: K }
type Place = Token<"placement"> & { readonly key: string }
type Exit = Token<"outgoing">
type Entry = Token<"incoming">
type Replacement = { leaving: Exit; arriving: Entry }
type Condition = Token<"condition">
type Play = Token<"operation">
type Rule = Token<"rule">
declare const material: unique symbol
type Air = Rule & { readonly [material]: "air" }
type Population = Rule & { readonly [material]: "population" }
type Device = Token<"device">
type Strip = Token<"rich-strip">
type Layout = Token<"layout">
declare const result: unique symbol
type Query<T> = Token<"query"> & { readonly [result]: T }
type Group = { name: string; selection: Reading<string> }
type Store = { used: number; capacity: number; renderer: string }
type Launch = { count: number; velocity: Vec }

interface Reading<T> { get(): T; subscribe(refresh: () => void): Stop }
interface Stream<T> { listen(receive: (event: T) => void): Stop }
interface Lease { remove(): void; readonly requestedAt: number }
interface Frame { read<T>(query: Query<T>): T | undefined }
type Presentation =
  | { state: "pending" | "disposed" }
  | { state: "current"; frame: Frame }
  | { state: "stale"; previous?: Frame; cause: unknown }
interface World {
  use(...rules: Rule[]): Lease
  select<T>(input: Reading<T>, choose: (value: T) => Rule[]): Lease
  replace(group: string, plan: (r: Replacement) => Play[]): Lease
  exit(group: string, plan: (old: Exit) => Play[]): Lease
  enter(group: string, plan: (next: Entry) => Play[]): Lease
  batch(commands: () => void): void
  readonly presentation: Reading<Presentation>
  dispose(): void
}

declare function place(key: string): Place
declare function elements(root: HTMLElement, group?: Group): Layout & {
  bind(p: Place, node: HTMLElement, actionRevision?: Reading<number>): Stop
}
declare function rich(strip: Strip, group?: Group): Layout
declare function motion(layout: Layout, device: Device): World
declare function signal<T>(initial: T): Reading<T> & { set(value: T): void }
declare function observe<T>(mobxSelector: () => T): Reading<T>
declare function events<T>(): Stream<T> & { emit(event: T): void }
declare function shatter(source: Exit, settings: { front: "left-to-right"; speed: number }): Play & {
  firstOpening: Condition; lastBreak: Condition; cold: Condition
}
declare function after(condition: Condition, ...ops: Play[]): Play
declare function assemble(target: Entry, settings: { supply: "new" | "recover" }): Play
declare function scramble(target: Entry): Play
declare function follow(p: Place): Rule
declare function grab(p: Place): Rule
declare function solid(p: Place): Rule
declare function hold(p: Place): Rule
declare function lamp(p: Place): Rule
declare function cord(a: Place, b: Place): Rule
declare function kick(p: Place, stream: Stream<Vec>): Rule
declare function vessel(p: Place, settings: { fill: Reading<number> }): Rule
declare function air(): Air
declare function population(material: { mass: number; area: number; drag: number }): Population
declare function emit(nozzle: Place, into: Population, from: Stream<Launch>): Rule
declare function expose(subject: Place | Population, medium: Air, law: Exchange<Area, Gas>): Rule
declare function velocity(medium: Air, at: Vec): Query<Vec>

interface Area { velocity: Vec; projected: number; drag: number }
interface Gas { velocity: Vec; density: number }
interface Exchange<A,B> {
  response(a: A, b: B): { force: Vec; slope: number }
}
