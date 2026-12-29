import type {
  AppliedLoad,
  Attribute,
  LoadReceiver,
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
// [LAW:composability] Attachment, loading and driving are independent uses.
function attach(endpoints: Mount): Hinge {
  return { id: pivot, endpoints };
}

type Receiver = LoadReceiver<typeof sheet, "N s">;
function push(
  target: Receiver,
  at: Local<typeof sheet>,
): AppliedLoad<Receiver> {
  return {
    target,
    at,
    x: { unit: "N s", value: 0 },
    y: { unit: "N s", value: 1 },
  };
}

type Motor = Subject<Hinge["id"], { actuation: "motor" }>;
function drive(target: Motor, speed: Speed) {
  return { target: target.id, speed } as const;
}

const angle: State<Quantity<"rad">, { solver: "rigid" }> = {
  initial: { unit: "rad", value: 0 },
  evolution: { solver: "rigid" },
};
const panel: Receiver &
  Anchor<typeof sheet> & { readonly angle: typeof angle } = {
  id: sheet,
  accepts: "N s",
  angle,
  anchor: holes.read(hole(outline, -1)),
};
const left = attach({ support: rail, [moving]: panel });
const rightAnchor = holes.read(hole(outline, 1));
const right = attach({
  support: rail,
  [moving]: { id: sheet, anchor: rightAnchor },
});
const replacementAnchor = revised.read(hole(replacement, 1));
const updated = attach({
  support: rail,
  [moving]: { id: sheet, anchor: replacementAnchor },
});
// @ts-expect-error A replacement selection cannot address the old outline.
const stale: Parameters<typeof holes.read>[0] = hole(replacement, 1);

const leftLoad = push(panel, left.endpoints[moving].anchor);
const rightLoad = push(
  { id: sheet, accepts: "N s" },
  right.endpoints[moving].anchor,
);
if (
  leftLoad.at.x !== -2 ||
  rightLoad.at.x !== 2 ||
  updated.endpoints[moving].anchor.frame.local !== sheet ||
  replacementAnchor.x !== rightLoad.at.x ||
  left.endpoints.support !== right.endpoints.support
)
  throw Error("sheet anchor");

const speed: Speed = { unit: "rad/s", value: 2 };
const command = drive({ id: left.id, actuation: "motor" }, speed);
for (const hinge of [left, right, updated]) {
  const motor = { ...hinge, actuation: "motor" } as const;
  const forward = drive(motor, speed);
  const reverse = drive(motor, { ...speed, value: -2 });
  if (
    command.target !== pivot ||
    forward.target !== command.target ||
    reverse.target !== command.target ||
    forward.speed.value !== 2 ||
    reverse.speed.value !== -2
  )
    throw Error("motor command");
}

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
  left.endpoints,
  new Bracket(panel),
  new PaintedBracket(panel),
]) {
  const hinge = attach(endpoints);
  if (
    hinge.endpoints[moving].anchor !== leftLoad.at ||
    drive({ ...hinge, actuation: "motor" }, speed).target !== command.target
  )
    throw Error("endpoint storage");
}

const motor = { actuation: "motor", speed } as const;
const other = Symbol("other hinge");
const different: Relationship<typeof other, Mount> = {
  id: other,
  endpoints: left.endpoints,
};
// @ts-expect-error A command stays addressed to its selected hinge.
const retargeted: typeof command = { ...command, target: other };
const measured = { ...left, speed };
// @ts-expect-error A speed reading doesn't actuate the passive hinge.
const passive: Motor = measured;
// @ts-expect-error An anonymous motor identifies no hinge.
const disconnected: Motor = motor;
// @ts-expect-error The motor belongs to a different connection.
const swapped: Motor = { ...different, ...motor };
// @ts-expect-error The sheet identity alone supplies no anchor.
const missing: Mount = { support: rail, [moving]: { id: sheet } };
// @ts-expect-error An anchor alone does not receive impulses.
const unprepared: Receiver = right.endpoints[moving];
// @ts-expect-error A force receiver cannot take the already integrated impulse.
const wrongQuantity: Receiver = { id: sheet, accepts: "N" };
// @ts-expect-error A support-local point cannot describe a load on the sheet.
const misplaced: typeof leftLoad = { ...leftLoad, at: rail.anchor };
const pixel: Point<"screen"> = { frame: "screen", x: 40, y: 10 };
// @ts-expect-error Screen coordinates require a physical mapping.
const projected: typeof leftLoad = { ...leftLoad, at: pixel };
const glow: Quantity<"brightness"> = { unit: "brightness", value: 1 };
// @ts-expect-error Changing brightness cannot apply an impulse.
const appearance: typeof leftLoad = { ...leftLoad, x: glow };
