import {
  captureLaunch,
  createTimedWorld,
  flight,
  accepted,
  type Launch,
} from "@promptctl/candymotion";
import { ms } from "./drive.js";
import { result } from "./result.js";
import { constant, launch } from "./grain-seeds.js";

// A queued birth owns its number until acceptance. A computed sender
// can be withdrawn independently after a failed joint proposal.
const w = createTimedWorld(Symbol(), { unit: "simulation ms", value: 100 });
const [state, port] = result(w.edit((d) => flight(d, Symbol(), constant(0))));
result(w.time.advance(1));
const read = () => result(w.read(state));
const send = (seed: Launch) =>
  w.edit((d) => {
    d.submit(port, "first", seed, captureLaunch);
    return [] as const;
  });
const start = read(),
  grain = launch(0, 2),
  other = launch(0, -3);
if (
  w.edit((d) => {
    d.submit(port, "first", grain, captureLaunch);
    d.submit(port, "second", other, captureLaunch);
    return [] as const;
  }).accepted ||
  w.time.wake
)
  throw Error("accepted competing launches");
const speed = { ...grain.velocity };
result(send({ ...grain, velocity: speed }));
speed.xPerSecond = 100;
const revision = w.revision;
if (
  send(other).accepted ||
  w.set(state, { kind: "emit", grains: [other] }).accepted ||
  w.revision !== revision ||
  read() !== start
)
  throw Error("lost pending birth");
const [source, competing] = result(
  w.edit((d) => {
    const source = d.install({ id: Symbol(), initial: 0 });
    return [
      source,
      d.contribute(
        port,
        { source: "second", decide: () => "once" },
        (n: number) => launch(n, -3),
        ["number"],
        { number: accepted(source) },
        (n) => n,
        captureLaunch,
      ),
    ] as const;
  }),
);
const failed = w.time.elapse(ms(100));
if (
  failed.accepted ||
  failed.transfers.length ||
  w.time.backlog !== 1 ||
  read() !== start
)
  throw Error("partial launch");
result(w.withdraw(competing));
result(w.withdraw(source));
const birth = w.time.elapse(ms(0));
result(birth);
const first = read(),
  id = first.member(0)!;
if (
  !id ||
  first.get(id)?.x !== 0 ||
  first.velocity(id)?.xPerSecond !== 2 ||
  birth.transfers.length !== 1 ||
  birth.transfers[0]?.source !== "first" ||
  send(other).accepted
)
  throw Error("lost issued birth");
const next = w.time.advance(1);
result(next);
if (next.transfers.length || read().get(id)?.x !== 0.2)
  throw Error("spent birth twice");
result(w.dispose());
