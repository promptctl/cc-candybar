import {
  source,
  isSource,
  type Control,
  type Dispose,
  type Events,
  type Input,
} from "./inputs.js";
import type { Point } from "./geometry.js";
import { fixed, hinge, slide, type Support } from "./constraints.js";
import type { Atmosphere, Medium } from "./air.js";
import { readBurst, type Launch } from "./particles.js";
import { capacity, fraction, fillLevel } from "./liquid.js";
import {
  emission,
  finish,
  finishProperty,
  lamp,
  paper,
  type Emitter,
  type Lamp,
  type Finish,
} from "./optics.js";
import type { Part } from "./rigid.js";

// [LAW:locality-or-seam] Behavior construction names placements. Only the
// mount can resolve a recipe to live bodies and its own dated inputs.
export const bind = Symbol("bind");
type Change = (apply: () => void) => void;
type Fields = Pick<Atmosphere, "flow" | "expose" | "emitter">;
type Installation = [sites: readonly Part[], change: Change, air: Fields];
interface Subscription {
  kind: "contribution";
  stop: Dispose;
}
interface Assignment {
  kind: "writer";
  stop: Dispose;
  refresh(): boolean;
}
export interface RejectedInput {
  readonly kind: "surface" | "light";
  readonly cause: unknown;
}
interface Settings {
  readonly rejected: RejectedInput | undefined;
  stop: Dispose;
}
type Receiver = Settings & { kind: "surface" };
type SourceLight = Settings & { kind: "light"; emit: Emitter };
export type Active = Subscription | Assignment | Receiver | SourceLight;

// [LAW:types-are-the-program] Ownership and wakeup answer different
// questions. A source contributes to the picture. Only a physical
// assignment has to refresh its load when the layout changes.
interface Recipe<K extends "motion" | "picture", T extends Active> {
  readonly affects: K;
  [bind](...args: Installation): T;
}
interface Writer {
  readonly kind: "writer";
  readonly controls: readonly [Control];
  readonly property: symbol;
  clear(site: Part): void;
}
interface Contribution {
  readonly kind: "contribution";
  readonly controls: readonly Control[];
}
export type Behavior =
  | (Writer & (Recipe<"motion", Assignment> | Recipe<"picture", Receiver>))
  | (Contribution &
      (Recipe<"motion", Subscription> | Recipe<"picture", SourceLight>));

function contribution(
  controls: readonly Control[],
  install: (...args: Installation) => Dispose,
): Behavior {
  return {
    kind: "contribution",
    affects: "motion",
    controls,
    [bind]: (...args) => ({ kind: "contribution", stop: install(...args) }),
  };
}

function writer<T>(
  control: Control,
  property: symbol,
  input: Input<T>,
  install: (site: Part) => (read: T) => boolean,
  clear: (site: Part) => void,
): Behavior {
  const values = source(input);
  return {
    kind: "writer",
    affects: "motion",
    controls: [control],
    property,
    clear,
    [bind](sites, change) {
      const assign = install(sites[0]!);
      const refresh = () => assign(values.get());
      return {
        kind: "writer",
        refresh,
        stop: values.subscribe(() => change(refresh)),
      };
    },
  };
}

function on(
  part: Control,
  install: (site: Part, change: Change) => Dispose,
): Behavior {
  return contribution([part], (sites, change) => install(sites[0]!, change));
}

// [LAW:parse-dont-validate] Check fixed parameters when the author builds
// a recipe, and reactive coordinates when each new value enters the view.
export function follow(part: Control, { frequency = 2.1 } = {}) {
  if (!Number.isFinite(frequency) || frequency <= 0)
    throw new RangeError("Expected a positive spring frequency in Hz");
  return on(part, (site) => site.follow(frequency));
}

export function liquid(
  part: Control,
  { fill, breadth = 0.004 }: { fill: Input<number>; breadth?: number },
): Behavior {
  const full = capacity(breadth, part.mass);
  return writer(
    part,
    fillLevel,
    typeof fill === "number" ? fraction(fill) : fill,
    (site) => {
      const supply = site.carry(full);
      return (value) => supply(fraction(value));
    },
    (site) => site.unload(),
  );
}

function resistance(value: number) {
  if (
    typeof value !== "number" ||
    value < 0 ||
    !Number.isFinite(Math.fround(value))
  )
    throw new RangeError("Expected non-negative resistance in solver range");
  return Math.fround(value);
}
function position({ x, y }: Point) {
  if (!Number.isFinite(x) || !Number.isFinite(y))
    throw new RangeError("Expected a finite point in metres");
  return { x, y };
}

export function rail(
  part: Control,
  guide: { axis: "x" | "y"; resistance?: number },
) {
  return support(part, slide(guide.axis, resistance(guide.resistance ?? 0)));
}

// [LAW:no-ambient-temporal-coupling] Keep the prior input until the view
// has integrated elapsed time. The latest change cannot alter that interval.
function livePoint(
  input: Input<Point>,
  change: Change,
  install: (read: () => Point) => Dispose,
) {
  const target = source(input);
  let at = position(target.get());
  const cancel = install(() => at);
  const stop = target.subscribe(() =>
    change(() => {
      at = position(target.get());
    }),
  );
  return () => {
    stop();
    cancel();
  };
}

function support(
  part: Control,
  ground: Support,
  offset: Input<Point> = { x: 0, y: 0 },
) {
  return on(part, (site, change) =>
    livePoint(offset, change, (read) =>
      site.joints.support(site, ground, read),
    ),
  );
}

// [LAW:single-enforcer] A source either rides on a control or stays at
// one world point. Binding a control waits for its first fitted placement.
function originOf(origin: Control | Point) {
  return "content" in origin
    ? { controls: [origin], kind: "attached" as const, origin }
    : { controls: [], kind: "fixed" as const, at: position(origin) };
}

// [LAW:parse-dont-validate] A bad edit changes only the report, never
// the accepted property. Each view reads on admission and notification.
// Constant setup errors go to the author at recipe construction.
function settings<T, V>(
  kind: RejectedInput["kind"],
  input: Input<T>,
  parse: (value: T) => V,
) {
  if (!isSource(input)) {
    const fixed = parse(input);
    return (_: Change, accept: (v: V) => void): Settings => {
      accept(fixed);
      return { rejected: undefined, stop: () => {} };
    };
  }
  return (change: Change, accept: (v: V) => void): Settings => {
    let rejected: Settings["rejected"];
    const read = () => {
      let value: V;
      try {
        value = parse(input.get());
      } catch (cause) {
        rejected = { kind, cause };
        return;
      }
      accept(value);
      rejected = undefined;
    };
    const stop = input.subscribe(() => change(read));
    read();
    return {
      get rejected() {
        return rejected;
      },
      stop,
    };
  };
}

// [LAW:composability] One surface supplies optical properties. Any
// number of independently attached lights can illuminate it.
export function surface(
  part: Control,
  material: Input<Partial<Finish>>,
): Behavior {
  const watch = settings("surface", material, finish);
  return {
    kind: "writer",
    affects: "picture",
    controls: [part],
    property: finishProperty,
    clear(site) {
      site.finish = paper;
    },
    [bind](sites, change) {
      const reading = watch(change, (next) => {
        sites[0]!.finish = next;
      });
      return {
        kind: "surface",
        get rejected() {
          return reading.rejected;
        },
        stop: reading.stop,
      };
    },
  };
}

export function light(origin: Control | Point, input: Input<Lamp>): Behavior {
  const site = originOf(origin);
  const watch = settings("light", input, lamp);
  return {
    kind: "contribution",
    affects: "picture",
    controls: site.controls,
    [bind](_, change) {
      let current: Lamp | undefined;
      const reading = watch(change, (next) => {
        current = next;
      });
      return {
        kind: "light",
        get rejected() {
          return reading.rejected;
        },
        stop: reading.stop,
        emit: emission(site, () => current),
      };
    },
  };
}

export function particles(
  origin: Control | Point,
  {
    air,
    bursts,
  }: { air: Medium; bursts: Pick<Events<readonly Launch[]>, "subscribe"> },
): Behavior {
  const site = originOf(origin);
  return contribution(site.controls, (sites, change, fields) => {
    const emitter = fields.emitter(air);
    const stop = bursts.subscribe((items) => {
      const snapshot = readBurst(items);
      // [LAW:no-ambient-temporal-coupling] Read one nozzle pose after
      // catch-up. A mixed burst always shares one physical instant.
      change(() =>
        emitter.emit(
          site.kind === "fixed"
            ? { center: site.at, angle: 0, velocity: { x: 0, y: 0 }, spin: 0 }
            : sites[0]!.state(),
          snapshot,
        ),
      );
    });
    return () => {
      stop();
      emitter.detach();
    };
  });
}

export function flow(
  field: Medium,
  origin: Control | Point,
  options: { force?: Input<Point>; offset?: Point } = {},
): Behavior {
  const offset = position(options.offset ?? { x: 0, y: 0 });
  const site = originOf(origin);
  const placement =
    site.kind === "attached"
      ? { origin: site.origin, offset }
      : { at: position({ x: site.at.x + offset.x, y: site.at.y + offset.y }) };
  const force = options.force ?? { x: 0.06, y: 0 };
  return contribution(site.controls, (_, change, air) =>
    livePoint(force, change, (read) =>
      air.flow(field, { ...placement, force: read }),
    ),
  );
}

export function airDrag(
  part: Control,
  field: Medium,
  { coefficient = 1.1 } = {},
): Behavior {
  if (!Number.isFinite(coefficient) || coefficient < 0)
    throw new RangeError("Expected non-negative drag coefficient");
  return contribution([part], (_, __, air) =>
    air.expose(field, { control: part, coefficient }),
  );
}

export function pin(part: Control, options: { offset?: Input<Point> } = {}) {
  return support(part, fixed, options.offset);
}

export function pivot(
  part: Control,
  options: { anchor?: Point; offset?: Input<Point>; resistance?: number } = {},
) {
  return support(
    part,
    hinge(
      position(options.anchor ?? { x: 0, y: 0 }),
      resistance(options.resistance ?? 0),
    ),
    options.offset,
  );
}

// [LAW:no-ambient-temporal-coupling] Canonical endpoints follow body
// admission in this view, independent of the order of recipe arguments.
function between(
  first: Control,
  second: Control,
  install: (a: Part, b: Part) => Dispose,
): Behavior {
  if (first === second) throw Error("Expected two distinct placements");
  return contribution([first, second], (sites) => {
    const a = sites[0]!,
      b = sites[1]!;
    return a.admission < b.admission ? install(a, b) : install(b, a);
  });
}

export function link(a: Control, b: Control): Behavior {
  return between(a, b, (first, second) => first.joints.link(first, second));
}
/** Oppose change in the distance between two body-local points.
 * Resistance is in N·s/m. An omitted anchor is the body's centre. */
export function damper(
  a: Control,
  b: Control,
  options: { resistance: number; anchorA?: Point; anchorB?: Point },
): Behavior {
  const from = position(options.anchorA ?? { x: 0, y: 0 });
  const to = position(options.anchorB ?? { x: 0, y: 0 });
  // [LAW:parse-dont-validate] Zero stiffness AND zero damping lock the
  // axis in Rapier. Require a positive coefficient at solver precision.
  const c = resistance(options.resistance);
  if (!c) throw new RangeError("Expected positive damper resistance in N·s/m");
  const anchor = (site: Part) => (site.control === a ? from : to);
  return between(a, b, (first, second) =>
    first.joints.damper(first, second, anchor(first), anchor(second), c),
  );
}

export const solid = (part: Control) => on(part, (site) => site.solid());
export const draggable = (part: Control) =>
  on(part, (site) => {
    site.draggable++;
    return () => {
      site.draggable--;
    };
  });

export type Impulse = Point;
export const impulse = (
  part: Control,
  pushes: Pick<Events<Impulse>, "subscribe">,
) =>
  on(part, (site, change) =>
    pushes.subscribe(({ x, y }) => {
      if (!Number.isFinite(x) || !Number.isFinite(y))
        throw new RangeError("Expected a finite impulse in N·s");
      change(() => site.push({ x, y }));
    }),
  );
