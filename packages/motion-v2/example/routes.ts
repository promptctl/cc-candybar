import {
  accepted,
  createTimedWorld,
  restore,
  type Flow,
  type Receiver,
  type Evolution,
} from "@promptctl/candymotion";
import { result } from "./result.js";
import { step } from "./drive.js";

const scope = Symbol(),
  version = "light",
  at = { id: Symbol(), initial: 0 };
const light: Receiver<Flow<number>, number> = {
  receive: (batch) =>
    batch.reduce(
      (n, q) => n + (q.direction === "credit" ? q.amount : -q.amount),
      0,
    ),
};
const integrate: Evolution<number, number | undefined, readonly [number]> = {
  initial: 0,
  continuation: "exact",
  evolve(prior, q) {
    const next = prior + (q ?? 0);
    return { next, output: [next], needs: [] };
  },
};
const supply = {
  source: "illumination",
  decide: (n: number) => (n ? ("once" as const) : ("wait" as const)),
};
const amount = (n: number) => n,
  credit = (n: number): Flow<number> => ({ direction: "credit", amount: n });
const external = {
  source: supply.source,
  decide: (q: Flow<number>) => supply.decide(q.amount),
};
const copy = (q: Flow<number>) => ({ ...q });
for (const reverse of [false, true])
  for (const exchange of [true, false]) {
    const w = createTimedWorld(scope, step);
    const [x, y, lamp, a, b] = result(
      w.edit((d) => {
        const x = d.install(at),
          y = d.install(at);
        return [
          x,
          y,
          d.install(at),
          d.receive([x], light, integrate),
          d.receive([y], light, integrate),
        ] as const;
      }),
    );
    const [ray] = result(
      w.edit((d) => {
        const to = reverse ? a : b,
          from = reverse ? b : a;
        return [
          exchange
            ? d.transfer(
                { from, to },
                supply,
                amount,
                ["beam"],
                { beam: accepted(lamp) },
                amount,
              )
            : d.contribute(
                to,
                external,
                credit,
                ["beam"],
                { beam: accepted(lamp) },
                amount,
                copy,
              ),
        ] as const;
      }),
    );
    result(w.time.advance(1));
    const saved = result(w.checkpoint({ guarantee: "exact", version }));
    result(w.dispose());
    function branch(wrong: boolean) {
      return restore(saved, scope, version, (d, pair) => {
        const v = pair(y, d.install(at)),
          u = pair(x, d.install(at)),
          input = pair(lamp, d.install(at));
        const right = pair(b, d.receive([v], light, integrate)),
          left = pair(a, d.receive([u], light, integrate));
        const route = pair.route(ray);
        const to = (route.to === a) !== wrong ? left : right;
        pair(
          ray,
          route.from
            ? d.transfer(
                { from: (route.from === a) !== wrong ? left : right, to },
                supply,
                amount,
                ["beam"],
                { beam: accepted(input) },
                amount,
              )
            : d.contribute(
                to,
                external,
                credit,
                ["beam"],
                { beam: accepted(input) },
                amount,
                copy,
              ),
        );
        return [u, v, input] as const;
      });
    }
    const bad = branch(true);
    if (bad.accepted || bad.target !== ray) throw Error("wrong route");
    const {
      world,
      bindings: [u, v, input],
    } = result(branch(false));
    if (world.time.wake) throw Error("resting beam");
    result(world.set(input, 4));
    const report = world.time.advance(1);
    result(report);
    if (
      report.transfers.length !== 1 ||
      result(world.read(reverse ? u : v)) !== 4 ||
      result(world.read(reverse ? v : u)) !== (exchange ? -4 : 0)
    )
      throw Error("routed to wrong body");
    result(world.dispose());
  }
