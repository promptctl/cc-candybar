import {
  createWorld,
  type Description,
  type Outcome,
  type Reference,
} from "@promptctl/candymotion";

function value<T>(outcome: Outcome<T>) {
  if (!outcome.accepted) throw Error(outcome.cause);
  return outcome.result;
}

const scope = Symbol("lab");
const world = createWorld(scope);
const other = createWorld(scope);
const body = Symbol("body");
type Body = Reference<typeof scope, typeof body, number>;
const description: Description<typeof body, number> = {
  id: body,
  initial: 5,
};
const original = value(world.install(description));
const sibling = value(world.install(description));
const foreign = value(other.install(description));

if (
  value(world.set(original, 12)) !== original ||
  value(world.read(original)) !== 12 ||
  value(world.read(sibling)) !== 5 ||
  value(other.read(foreign)) !== 5
)
  throw Error("independent live values");

const material = Symbol("material");
const shape: Description<typeof material, { width: number }> = {
  id: material,
  initial: { width: 4 },
  capture: (p: { width: number }) => ({ ...p }),
};
const region = value(world.install(shape));
shape.initial.width = 10;
const observed = value(world.read(region));
observed.width = 11;
const before = world.revision;
const replacement = value(world.replace(original, description));
if (
  replacement === original ||
  replacement.id !== original.id ||
  world.revision !== before + 1 ||
  value(world.read(region)).width !== 4
)
  throw Error("representation lifetime");

const proposed = { width: 6 };
value(world.set(region, proposed));
proposed.width = 9;
if (value(world.read(region)).width !== 6) throw Error("aliased edit");

function reject(
  action: () => Outcome<unknown>,
  ref: Body,
  cause: "retired reference" | "foreign world",
) {
  const { revision, size } = world;
  const result = action();
  if (
    result.accepted ||
    result.cause !== cause ||
    result.target !== ref ||
    result.requirement !== "live subject" ||
    world.revision !== revision ||
    world.size !== size
  )
    throw Error("invalid reference");
}

for (const [ref, cause] of [
  [original, "retired reference"],
  [foreign, "foreign world"],
] as const) {
  reject(() => world.set(ref, -1), ref, cause);
  reject(() => world.withdraw(ref), ref, cause);
  reject(() => world.replace(ref, description), ref, cause);
  reject(() => world.read(ref), ref, cause);
  if (
    value(world.read(replacement)) !== 5 ||
    value(world.read(sibling)) !== 5 ||
    value(other.read(foreign)) !== 5 ||
    other.revision !== 1
  )
    throw Error("rejected edit changed an occupant");
}
value(world.set(replacement, 8));
if (value(world.read(replacement)) !== 8) throw Error("valid subsequent edit");

// [LAW:behavior-not-structure] The provider is free to repack its selection.
// The saved references must still address the intended members.
const emitter = value(world.install({ ...description, id: Symbol("source") }));
const a = value(world.install(description)),
  b = value(world.install(description));
const packed = [b, a];
value(world.withdraw(emitter));
packed.reverse();
value(world.set(b, 9));
if (packed.indexOf(b) !== 1 || value(world.read(a)) !== 5)
  throw Error("reorder");
value(world.withdraw(a));
packed.shift();
const c = value(world.install(description));
packed.push(c);
if (packed.indexOf(b) !== 0 || value(world.read(b)) !== 9)
  throw Error("compaction");
value(world.set(b, 10));
const next = value(world.replace(c, description));
packed[1] = next;
value(world.set(next, 11));
for (const old of [a, c])
  reject(() => world.set(old, 0), old, "retired reference");
if (
  packed.map((ref) => value(world.read(ref))).join() !== "10,11" ||
  value(world.read(sibling)) !== 5 ||
  value(world.read(region)).width !== 6
)
  throw Error("stale command affected a surviving member");

function controls(result: Outcome<Body>) {
  const elsewhere = Symbol("elsewhere");
  // @ts-expect-error A mutable value must supply its capture operation.
  world.install({ id: material, initial: { width: 4 } });
  // @ts-expect-error All possible values must support independent capture.
  const mixed: Description<typeof material, number | { width: number }> = {
    id: material,
    initial: 4,
  };
  // @ts-expect-error A distinct static scope cannot address this reference.
  createWorld(elsewhere).read(sibling);
  // @ts-expect-error An authored name cannot create a live reference.
  const invented: Body = { id: body };
  // @ts-expect-error A copy of the public fields is not an admission.
  const copied: Body = { ...sibling };
  // @ts-expect-error Only an accepted result grants a reference.
  world.withdraw(result.result);
  // @ts-expect-error A string is not a body value.
  world.set(sibling, "zero");
  // @ts-expect-error Widening a writable reference could change its value type.
  const anyValue: Reference<typeof scope, typeof body, number | string> =
    sibling;
}

// [LAW:verifiable-goals] A provider can implement capture with an instance
// method. Every accepted observation reports exactly the revision it saw.
class Panel {
  readonly id: typeof body = body;
  readonly initial = { width: 7 };
  private readonly copy = (p: { width: number }) => ({ ...p });
  capture(p: { width: number }) {
    return this.copy(p);
  }
}
const lab = createWorld(scope);
function at<T>(revision: number, outcome: Outcome<T>) {
  if (
    !outcome.accepted ||
    outcome.revision !== revision ||
    lab.revision !== revision
  )
    throw Error("unexpected publication");
  return outcome.result;
}
const panel = at(1, lab.install(new Panel()));
at(2, lab.set(panel, { width: 9 }));
if (at(2, lab.read(panel)).width !== 9) throw Error("panel edit");
const fresh = at(3, lab.replace(panel, new Panel()));
if (at(3, lab.read(fresh)).width !== 7) throw Error("panel replacement");
at(4, lab.withdraw(fresh));
