import {
  createWorld,
  type Combine,
  type Outcome,
  type Contribution,
  type Quantity,
} from "@promptctl/candymotion";
import { left, right, original, partition, pieces, sheet } from "./ring.js";
import { cut } from "./support.js";

function success<T>(outcome: Outcome<T>) {
  if (!outcome.accepted) throw Error(outcome.cause);
  return outcome;
}
function refused(outcome: Outcome<unknown>) {
  if (outcome.accepted || outcome.accounting?.length)
    throw Error("unexpected publication");
  return outcome;
}
function delta<U extends string>(
  unit: U,
  value: number,
): Contribution<Quantity<U>> {
  return { amount: { unit, value } };
}
const impulse = (x: number) => delta("N s", x);
const sum: Combine<number, "N s"> = (prior, batch) => ({
  kind: "keep",
  value: batch.reduce((x, item) => x + item.amount.value, prior),
});
const cell = (initial: number) => ({ id: Symbol(), initial });
for (const reverse of [false, true]) {
  const w = createWorld(Symbol());
  const batches: string[] = [];
  const { air, a, b, plain } = success(
    w.edit((d) => {
      const first = d.receiver(cell(0), sum),
        second = d.receiver(cell(0), sum);
      const air = d.receiver(cell(0), ((prior, batch, at) => {
        batches.push(batch.map((x) => x.amount.value).join());
        return sum(prior, batch, at);
      }) satisfies typeof sum);
      return {
        air,
        a: reverse ? second : first,
        b: reverse ? first : second,
        plain: d.install(cell(0)),
      };
    }),
  ).result;
  const result = success(
    w.edit((d) => {
      d.transfer(impulse(0.4), air, a);
      d.transfer(impulse(-0.2), air, b);
      return {};
    }),
  );
  if (
    batches.join() !== "-0.4,0.2" ||
    batches.length !== 1 ||
    result.accounting.length !== 2 ||
    success(w.read(a)).result !== 0.4 ||
    success(w.read(b)).result !== -0.2 ||
    success(w.read(air)).result !== -0.2
  )
    throw Error("unbalanced wind");
  const source = { kind: "source", cause: "prescribed wind" } as const;
  const outside = success(
    w.edit((d) => {
      d.external(impulse(0.4), a, source);
      d.external(impulse(-0.2), b, source);
      return {};
    }),
  );
  const change = outside.accounting.reduce((n, fact) => {
    if (
      fact.kind !== "external" ||
      fact.boundary.cause !== source.cause ||
      fact.quantity.unit !== "N s"
    )
      throw Error("missing origin");
    return n + fact.quantity.value;
  }, 0);
  if (
    change !== 0.2 ||
    success(w.read(air)).result !== -0.2 ||
    batches.length !== 1
  )
    throw Error("prescribed reaction");
  const before = w.revision;
  refused(
    w.edit((d) => {
      d.transfer(impulse(1), a, b);
      d.set(b, 0);
      return {};
    }),
  );
  if (w.revision !== before || success(w.read(a)).result !== 0.8)
    throw Error("competing assignment");
  function controls(d: Parameters<Parameters<typeof w.edit>[0]>[0]) {
    // @ts-expect-error A regular value cannot receive an impulse.
    d.transfer(impulse(1), a, plain);
    // @ts-expect-error An impulse receiver cannot integrate a force.
    d.transfer(delta("N", 1), a, b);
    const evidence = result.accounting[0];
    if (evidence?.kind === "transfer") {
      // @ts-expect-error Accounting is not a contribution.
      d.transfer(evidence, a, b);
    }
  }
}

type Unit = "kg" | "kg m/s" | "kg m²/s";
type Material = Record<Unit, number>;
const material = (mass: number, p: number, L = 0): Material => ({
  kg: mass,
  "kg m/s": p,
  "kg m²/s": L,
});
const piece = (id: symbol, initial: Material) => ({
  id,
  initial,
  capture: (m: Material) => ({ ...m }),
});
function balance(block = false): Combine<Material, Unit> {
  return (prior, batch) => {
    if (block) return { kind: "refuse", cause: "closed" };
    for (const { amount } of batch) prior[amount.unit] += amount.value;
    if (prior.kg === 0 && prior["kg m/s"] === 0 && prior["kg m²/s"] === 0)
      return { kind: "retire", cause: "all material transferred" };
    if (prior.kg <= 0) return { kind: "refuse", cause: "unassigned momentum" };
    return { kind: "keep", value: prior };
  };
}
for (const action of [
  "donor refuses",
  "collector refuses",
  "collect",
  "outlet",
]) {
  const w = createWorld(Symbol());
  const { donor, collector } = success(
    w.edit((d) => ({
      donor: d.receiver(
        piece(Symbol(), material(1, 2)),
        balance(action === "donor refuses"),
      ),
      collector: d.receiver(
        piece(Symbol(), material(1, 0)),
        balance(action === "collector refuses"),
      ),
    })),
  ).result;
  success(w.compute(8));
  const before = w.revision;
  const attempt = w.edit((d) => {
    if (action === "outlet") {
      const boundary = { kind: "outlet", cause: "lower edge" } as const;
      d.external(delta("kg", -1), donor, boundary);
      d.external(delta("kg m/s", -2), donor, boundary);
    } else {
      d.transfer(delta("kg", 1), donor, collector);
      d.transfer(delta("kg m/s", 2), donor, collector);
    }
    return {};
  });
  const received = success(w.read(collector)).result;
  if (action.endsWith("refuses")) {
    refused(attempt);
    const unchanged = success(w.read(donor)).result;
    if (
      w.revision !== before ||
      unchanged.kg !== 1 ||
      unchanged["kg m/s"] !== 2 ||
      received.kg !== 1 ||
      received["kg m/s"] !== 0
    )
      throw Error("partial collection");
    continue;
  }
  const facts = success(attempt).accounting;
  if (
    facts.some((f) => f.tick.value !== 8 || f.revision !== before + 1) ||
    facts.length !== 3 ||
    !facts.some((f) => f.kind === "retirement" && f.subject === donor) ||
    w.read(donor).accepted
  )
    throw Error("donor retained");
  if (action === "outlet") {
    if (
      received.kg !== 1 ||
      facts
        .filter(
          (f) => f.kind === "external" && f.boundary.cause === "lower edge",
        )
        .map((f) => (f.kind === "external" ? f.quantity.value : 0))
        .join() !== "-1,-2"
    )
      throw Error("outlet");
  } else if (received.kg !== 2 || received["kg m/s"] / received.kg !== 1)
    throw Error("capture");
  refused(
    w.edit((d) => {
      d.transfer(delta("kg", 1), donor, collector);
      return {};
    }),
  );
}

for (const halves of [
  [left, right],
  [right, left],
]) {
  const world = createWorld(Symbol());
  const anchor = original(2, 0.5);
  const map = partition(halves);
  const initial = success(
    world.edit((d) => {
      const ring = d.receiver(
        piece(anchor.face.id, material(12, 12, 24)),
        balance(),
      );
      const point = d.install({
        id: Symbol(),
        initial: anchor,
        capture: (p) => ({ face: { ...p.face }, local: { ...p.local } }),
      });
      const support = d.connect({
        id: Symbol(),
        endpoints: { body: ring, point },
        requirements: {
          body: { accepts: (m) => m.kg === 12 },
          point: { accepts: (p) => p.face.id === anchor.face.id },
        },
      });
      return { ring, support };
    }),
  );
  const { ring, support } = initial.result;
  const previous = success(world.read(support)).result.point;
  function split(choice?: symbol, wrong = false) {
    return world.edit((d) => {
      function half(part: typeof left) {
        const child = d.receiver(
          piece(part.face.id, material(0, 0)),
          balance(),
        );
        d.transfer(delta("kg", part.area), ring, child);
        d.transfer(delta("kg m/s", part.area), ring, child);
        d.transfer(
          delta("kg m²/s", part.firstMoment + (wrong ? 1 : 0)),
          ring,
          child,
        );
        return child;
      }
      const first = half(left),
        second = half(right);
      const resolved = cut(
        { shape: sheet, anchor: success(world.read(previous)).result },
        pieces,
        map.survivors,
        choice,
      );
      const children = { first, second };
      if (resolved.shape === sheet || !resolved.anchor) return children;
      d.withdraw(support);
      d.withdraw(previous);
      const body = resolved.anchor.face.id === left.face.id ? first : second;
      const point = d.install({
        id: Symbol(),
        initial: resolved.anchor,
        capture: (p) => ({ face: { ...p.face }, local: { ...p.local } }),
      });
      const connection = d.connect({
        id: Symbol(),
        endpoints: { body, point },
        requirements: {
          body: { accepts: (m) => m.kg === 6 },
          point: { accepts: (p) => p.face.id === body.id },
        },
      });
      return { ...children, connection };
    });
  }
  const issue = refused(split());
  if (
    issue.connection !== support ||
    refused(split(right.face.id, true)).cause !== "unassigned momentum" ||
    world.revision !== initial.revision ||
    world.size !== 3 ||
    success(world.read(support)).result.body !== ring ||
    success(world.read(ring)).result["kg m²/s"] !== 24
  )
    throw Error("partial cut");
  const retained = success(
    world.read(success(world.read(support)).result.point),
  ).result;
  if (
    retained.face.id !== anchor.face.id ||
    retained.local.frame !== sheet ||
    retained.local.x !== 2 ||
    retained.local.y !== 0.5
  )
    throw Error("lost original support point");
  const result = success(split(right.face.id));
  const { first, second } = result.result;
  if (!("connection" in result.result))
    throw Error("missing replacement support");
  const replacement = success(world.read(result.result.connection)).result;
  const mounted = success(world.read(replacement.point)).result;
  if (
    mounted.face.id !== right.face.id ||
    mounted.local.frame !== pieces ||
    mounted.local.x !== 2 ||
    mounted.local.y !== 0.5 ||
    world.read(previous).accepted
  )
    throw Error("lost remapped support point");
  const a = success(world.read(first)).result,
    b = success(world.read(second)).result;
  if (
    replacement.body !== second ||
    world.read(ring).accepted ||
    world.read(support).accepted ||
    first === second ||
    a.kg !== 6 ||
    b.kg !== 6 ||
    a["kg m/s"] !== 6 ||
    b["kg m/s"] !== 6 ||
    a["kg m²/s"] !== 5 ||
    b["kg m²/s"] !== 19
  )
    throw Error("unbalanced split");
  for (const child of [first, second]) {
    if (
      result.accounting.filter(
        (f) =>
          f.kind === "transfer" &&
          f.from === ring &&
          f.to === child &&
          f.revision === result.revision,
      ).length !== 3
    )
      throw Error("missing lineage");
  }
}

// A receiver stores tenths externally or accumulates directly. Its rule
// may use submission order even when a different member was installed first.
for (const swap of [false, true]) {
  const w = createWorld(Symbol());
  type Log = { value: number; order: number[] };
  const ordered: Combine<Log, "N s"> = (prior, batch) => {
    for (const { amount } of batch) {
      prior.order.push(amount.value);
      prior.value += amount.value * 10;
    }
    return { kind: "keep", value: prior };
  };
  const setup = success(
    w.edit((d) => {
      const sender = () => d.receiver(cell(9), sum);
      const receiver = () =>
        d.receiver(
          {
            id: Symbol(),
            initial: { value: 0, order: [] } as Log,
            capture: (log) => ({ ...log, order: log.order.slice() }),
          },
          ordered,
        );
      const { a, b } = swap
        ? { b: receiver(), a: sender() }
        : { a: sender(), b: receiver() };
      d.transfer(impulse(3), a, b);
      d.transfer(impulse(1), a, b);
      return { a, b };
    }),
  );
  const log = success(w.read(setup.result.b)).result;
  if (
    log.value !== 40 ||
    log.order.join() !== "3,1" ||
    success(w.read(setup.result.a)).result !== 5
  )
    throw Error("receiver order or representation");
}

const lab = createWorld(Symbol());
let called = 0;
const { from, to } = success(
  lab.edit((d) => ({
    from: d.receiver(cell(3), ((prior, batch, at) => {
      called++;
      return sum(prior, batch, at);
    }) satisfies typeof sum),
    to: d.receiver(cell(0), sum),
  })),
).result;
success(lab.withdraw(to));
const stale = refused(
  lab.edit((d) => {
    d.transfer(impulse(1), from, to);
    return {};
  }),
);
if (stale.target !== to || called !== 0 || success(lab.read(from)).result !== 3)
  throw Error("started an invalid transfer");
