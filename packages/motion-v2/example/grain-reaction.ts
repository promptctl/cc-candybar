import {
  createTimedWorld,
  flight,
  accepted,
  captureGrainImpulse,
  whole,
  type Flight,
  type GrainImpulse,
  type Flow,
  type Route,
} from "@promptctl/candymotion";
import { result } from "./result.js";
import { launch, constant } from "./grain-seeds.js";
import { ms } from "./drive.js";

const scope = Symbol();
const w = createTimedWorld(scope, { unit: "simulation ms", value: 100 });
const sender = { source: "kick", decide: () => "once" as const };
const member = () =>
  result(
    w.edit((d) =>
      flight(d, Symbol(), constant(0), undefined, { unit: "kg", value: 1 }),
    ),
  );
const [a, , from] = member(),
  [b, , to] = member();
const fire = result(w.install({ id: Symbol(), initial: true }));
const seed = { kind: "emit", grains: [launch(1, 0)] } as const;
result(w.set(a, seed));
result(w.set(b, seed));
const left = () => result(w.read(a)),
  right = () => result(w.read(b));
const id = left().member(1)!,
  retired = right().member(1)!;
result(w.set(b, { kind: "retire", id: retired }));
result(w.set(b, seed));
const impulse: GrainImpulse = {
  frame: "world",
  unit: "N s",
  x: 0,
  y: 1,
  from: id,
  to: right().member(1)!,
};
const credit: Flow<GrainImpulse> = { direction: "credit", amount: impulse };
const copy = (flow: Flow<GrainImpulse>) => ({
  ...flow,
  amount: captureGrainImpulse(flow.amount),
});
// @ts-expect-error This endpoint can only participate in a pair.
if (w.edit((d) => d.submit(to, "credit", credit, copy)).accepted)
  throw Error("direct credit");
const one = () => true;
function route(path: Route<typeof scope, GrainImpulse>) {
  return w.edit(
    (d) =>
      [
        d.transferEach(
          path,
          sender,
          () => [impulse],
          [0],
          [accepted(fire)],
          one,
          captureGrainImpulse,
        ),
      ] as const,
  );
}
// @ts-expect-error A reaction needs the debited owner.
if (route({ to }).accepted || route({ from: to, to }).accepted)
  throw Error("no opposite receiver");
const second = w.edit((d) => {
  // @ts-expect-error A flight observer has no authority to replace the state.
  const output = whole<typeof scope, Flight>(a, Object.is);
  d.derive(output, () => left(), [0], [accepted(fire)], one);
});
if (second.accepted || second.cause !== "competing writers")
  throw Error("competing writer");
const oldA = left(),
  oldB = right();
for (const mode of ["single", "stale", "partial"] as const) {
  const [bad] = result(
    w.edit((d) => {
      function* amounts() {
        yield impulse;
        if (mode === "partial") throw Error("incomplete selection");
        yield { ...impulse, to: retired };
      }
      return [
        mode === "single"
          ? d.contribute(
              // @ts-expect-error A single contribution would omit the reaction.
              to,
              sender,
              () => credit,
              [0],
              [accepted(fire)],
              one,
              copy,
            )
          : d.transferEach(
              { from, to },
              sender,
              amounts,
              [0],
              [accepted(fire)],
              one,
              captureGrainImpulse,
            ),
      ] as const;
    }),
  );
  const failure = w.time.elapse(ms(w.time.backlog ? 0 : 100));
  if (
    failure.accepted ||
    failure.transfers.length ||
    w.time.backlog !== 1 ||
    left() !== oldA ||
    right() !== oldB
  )
    throw Error("incomplete exchange " + mode);
  result(w.withdraw(bad));
}
result(route({ from, to }));
const retry = w.time.elapse(ms(0));
result(retry);
if (
  retry.transfers.length !== 1 ||
  left().get(id)?.y !== -0.1 ||
  right().get(impulse.to)?.y !== 0.1
)
  throw Error("missing opposite movement");
result(w.dispose());
