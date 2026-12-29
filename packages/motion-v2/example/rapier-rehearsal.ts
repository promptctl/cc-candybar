import { accepted } from "@promptctl/candymotion";
import { loadRapier, type AssemblyFrame } from "@promptctl/candymotion/rapier";
import { counted, nativeCost } from "./rapier-counters.js";
import { ring } from "./marked-cut.js";
import { landing } from "./rapier-landing.js";
import { result } from "./result.js";

const R = await loadRapier();
function take(refuse: boolean) {
  const costs = nativeCost();
  const { world, state, id, base, strike, retire } = landing(
    { ...R, ...counted(R, () => costs) },
    ring(),
  );
  const { time } = world;
  const read = () => result(world.read(state));
  let block = refuse;
  result(
    world.connect(
      [
        {
          role: "trial",
          accepts: (frame: AssemblyFrame) =>
            !block || !frame.contacts.some((c) => c.kind === "solved"),
        },
      ],
      { trial: state },
    ),
  );
  const condition = result(
    world.watch(
      [accepted(state, (f) => f.get(id)?.y)],
      (y) => y !== undefined && y > 100,
      () => {},
    ),
  );
  const samples: unknown[] = [];
  let strikes = 0,
    solved = 0;
  function flight() {
    const start = time.tick.value;
    const impacts = [];
    while (time.wake) {
      if (time.tick.value > start + 2000) throw Error("did not sleep");
      const previous = read(),
        rev = world.revision,
        tick = time.tick.value;
      let span = time.elapse({ unit: "host ms", value: 10 });
      if (!span.accepted) {
        if (
          !block ||
          span.completed ||
          span.transfers.length ||
          span.occurrences.length ||
          world.revision !== rev ||
          time.tick.value !== tick ||
          read() !== previous
        )
          throw Error("unaccepted impact");
        block = false;
        span = time.elapse({ unit: "host ms", value: 0 });
        if (!span.accepted || !span.transfers.some((t) => t.kind === "solved"))
          throw Error("missed retry");
      }
      const frame = read(),
        body = frame.get(id);
      if (
        !body ||
        !frame.get(base) ||
        time.tick.value !== tick + 1 ||
        span.occurrences.length !== frame.contacts.length
      )
        throw Error("identity or interval");
      for (const transfer of span.transfers) {
        if (transfer.kind === "contribution") strikes++;
        if (transfer.kind === "solved") solved++;
      }
      for (const c of frame.contacts) {
        if (
          !(
            (c.from === base && c.to === id) ||
            (c.from === id && c.to === base)
          )
        )
          throw Error("unrelated pair");
        if (c.kind === "solved" && c.began) impacts.push(time.tick.value);
      }
      samples.push([time.tick.value, body, frame.contacts]);
    }
    if (!impacts.length || !read().get(id)?.sleeping) throw Error("no landing");
    return { impacts, rest: time.tick.value };
  }
  const first = flight();
  const held = read(),
    cost = JSON.stringify(costs),
    rev = world.revision;
  result(time.advance(360000));
  if (
    read() !== held ||
    JSON.stringify(costs) !== cost ||
    rev !== world.revision ||
    condition.failure ||
    time.wake
  )
    throw Error("idle work");
  result(strike());
  const second = flight();
  if (strikes !== 2 || block) throw Error("lost strike or refusal");
  result(retire());
  if (read().get(id) || !read().get(base)) throw Error("retired wrong member");
  result(world.dispose());
  if (costs.releases !== costs.queues + costs.worlds)
    throw Error("native leak");
  console.log({ refuse, first, second, strikes, solved, costs });
  return JSON.stringify(samples);
}
if (take(false) !== take(true))
  throw Error("retry changed accepted trajectory");
