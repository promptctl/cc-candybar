import type {
  AppliedLoad,
  Attribute,
  Point,
  Quantity,
  Relationship,
  Selection,
  State,
  Subject,
} from "@promptctl/candymotion";

const sheet = Symbol("sheet body"),
  support = Symbol("support"),
  pivot = Symbol("pivot");
const moving = Symbol("moving end");
type Local<Id extends symbol> = Point<{ readonly local: Id }>;
type Anchor<Id extends symbol> = Subject<Id, { anchor: Local<Id> }>;
type Mount = {
  readonly support: Anchor<typeof support>;
  readonly [moving]: Anchor<typeof sheet>;
};
type Hinge = Relationship<typeof pivot, Mount>;
type Speed = Quantity<"rad/s">;

const rail: Anchor<typeof support> = {
  id: support,
  anchor: { frame: { local: support }, x: 0, y: 0 },
};
// [LAW:one-way-deps] Either outline can locate a hole on the same body.
const outline = Symbol("outline"),
  replacement = Symbol("replacement outline");
type Edge = { readonly side: -1 | 1 };
type Hole<R extends symbol> = Selection<R, "point"> & Edge;
function hole<R extends symbol>(
  representation: R,
  side: Edge["side"],
): Hole<R> {
  return { representation, domain: "point", side };
}
function locate({ side }: Edge): Local<typeof sheet> {
  return { frame: { local: sheet }, x: side * 2, y: 1 };
}
const holes: Attribute<Hole<typeof outline>, Local<typeof sheet>> = {
  representation: outline,
  domain: "point",
  read: locate,
};
const revised: Attribute<Hole<typeof replacement>, Local<typeof sheet>> = {
  representation: replacement,
  domain: "point",
  read: locate,
};
const angle: State<Quantity<"rad">, { solver: "rigid" }> = {
  initial: { unit: "rad", value: 0 },
  evolution: { solver: "rigid" },
};
function suspend(anchor: Local<typeof sheet>) {
  const panel: Anchor<typeof sheet> & {
    readonly angle: typeof angle;
    readonly accepts: "N s";
  } = {
    id: sheet,
    angle,
    accepts: "N s",
    anchor,
  };
  const hinge: Hinge = {
    id: pivot,
    endpoints: { support: rail, [moving]: panel },
  };
  const impulse: AppliedLoad<typeof panel> = {
    target: panel,
    at: panel.anchor,
    x: { unit: "N s", value: 0 },
    y: { unit: "N s", value: 1 },
  };
  return { hinge, impulse, panel };
}

type Motor = Subject<Hinge["id"], { actuation: "motor" }>;
function drive(target: Motor, speed: Speed) {
  return { target: target.id, speed };
}
const left = suspend(holes.read(hole(outline, -1)));
const right = suspend(holes.read(hole(outline, 1)));
const updated = suspend(revised.read(hole(replacement, 1)));
// @ts-expect-error A replacement selection cannot address the old outline.
const stale: Parameters<typeof holes.read>[0] = hole(replacement, 1);
const speed: Speed = { unit: "rad/s", value: 2 };
const command = drive({ id: left.hinge.id, actuation: "motor" }, speed);
const remounted = drive({ ...updated.hinge, actuation: "motor" }, speed);
const relocated = drive({ ...right.hinge, actuation: "motor" }, speed);
const reverse = drive(
  { ...right.hinge, actuation: "motor" },
  { ...speed, value: -2 },
);
if (
  command.target !== pivot ||
  remounted.target !== command.target ||
  updated.panel.anchor.frame.local !== sheet ||
  updated.impulse.at.x !== right.impulse.at.x ||
  relocated.target !== command.target ||
  relocated.speed.value !== command.speed.value ||
  reverse.target !== pivot ||
  command.speed.value !== 2 ||
  reverse.speed.value !== -2 ||
  left.hinge.endpoints.support !== right.hinge.endpoints.support ||
  right.hinge.endpoints[moving].anchor !== right.impulse.at ||
  left.impulse.at.x !== -2 ||
  right.impulse.at.x !== 2
)
  throw Error("suspension");

// [LAW:one-way-deps] Only the declared endpoints supply the physical anchors.
class Bracket {
  readonly support = rail;
  constructor(private readonly cache: Anchor<typeof sheet>) {}
  get [moving]() {
    return this.cache;
  }
}
class PaintedBracket {
  readonly support = rail;
  #panel: Anchor<typeof sheet>;
  constructor(panel: Anchor<typeof sheet>) {
    this.#panel = panel;
  }
  get [moving]() {
    return this.#panel;
  }
  get paint(): never {
    throw Error("unrelated paint read");
  }
}
for (const endpoints of [
  left.hinge.endpoints,
  new Bracket(left.panel),
  new PaintedBracket(left.panel),
]) {
  const hinge: Hinge = { id: pivot, endpoints };
  if (
    hinge.endpoints[moving].anchor !== left.impulse.at ||
    drive({ ...hinge, actuation: "motor" }, speed).target !== command.target
  )
    throw Error("endpoint storage");
}

const motor = { actuation: "motor", speed } as const;
const other = Symbol("other hinge");
const different: Relationship<typeof other, Mount> = {
  id: other,
  endpoints: left.hinge.endpoints,
};
const measured = { ...left.hinge, speed };
// @ts-expect-error A speed reading doesn't actuate the passive hinge.
const passive: Motor = measured;
// @ts-expect-error An anonymous motor identifies no hinge.
const disconnected: Motor = motor;
// @ts-expect-error The motor belongs to a different connection.
const swapped: Motor = { ...different, ...motor };
// @ts-expect-error The sheet identity alone supplies no anchor.
const missing: Mount = { support: rail, [moving]: { id: sheet } };
// @ts-expect-error A support-local point cannot describe a load on the sheet.
const misplaced: typeof left.impulse = { ...left.impulse, at: rail.anchor };
const pixel: Point<"screen"> = { frame: "screen", x: 40, y: 10 };
// @ts-expect-error Screen coordinates require a physical mapping.
const projected: typeof left.impulse = { ...left.impulse, at: pixel };
const glow: Quantity<"brightness"> = { unit: "brightness", value: 1 };
// @ts-expect-error Changing brightness cannot apply an impulse.
const appearance: typeof left.impulse = { ...left.impulse, x: glow };
