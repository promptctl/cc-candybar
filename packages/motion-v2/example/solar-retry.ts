import { createTimedWorld, type Advance } from "@promptctl/candymotion";
import { result } from "./result.js";
import { aim } from "./solar-aim.js";
import { guidedBody, mount } from "./solar-mechanics.js";
import { front, plate } from "./solar-surfaces.js";
import { sunlight, type Beam } from "./sunshine.js";

function check(ok: boolean, what: string): asserts ok {
  if (!ok) throw new Error(what);
}

function run(
  site: "sample" | "receiver",
  grouped: boolean,
  replaceArea = false,
) {
  const w = createTimedWorld(Symbol(), { unit: "simulation ms", value: 100 });
  const reason = new Error(site);
  let unavailable = true;
  const beam: Beam = {
    sample(at, t) {
      if (unavailable && site === "sample" && t.value === 1) throw reason;
      return sunlight.sample(at, t);
    },
  };
  const body = guidedBody(2);
  const priors: number[] = [];
  const [port, speed, impulse, surface, requested, force, law, , sender] =
    result(
      w.edit((d) => {
        const mounted = mount(d, {
          receiver: {
            receive(loads) {
              if (unavailable && site === "receiver" && loads[0].x.value === 10)
                throw reason;
              return body.receiver.receive(loads);
            },
          },
          motion: {
            ...body.motion,
            evolve(prior, input, interval) {
              priors.push(prior);
              const step = body.motion.evolve(prior, input, interval);
              return step.kind === "lost state"
                ? step
                : { ...step, occurrences: [step.next] };
            },
          },
        });
        const light = aim(
          d,
          plate.read(front),
          beam,
          w.time.tick,
          mounted.port,
        );
        const [, sampleTick] = light;
        d.at(
          { unit: "simulation tick", value: 1 },
          "second exposure",
          sampleTick,
          () => 1,
        );
        return [
          mounted.port,
          mounted.speed,
          mounted.impulse,
          ...light,
        ] as const;
      }),
    );
  const log = result(w.subscribe(port));
  function recorded(
    report: Advance,
    tick: number,
    newtons: number,
    velocity: number,
  ) {
    const [event] = report.occurrences;
    const [transfer] = report.transfers;
    check(
      report.completed === 1 &&
        report.tick.value === tick &&
        report.occurrences.length === 1 &&
        event?.origin === port &&
        event.tick.value === tick &&
        event.payload === velocity,
      "speed event",
    );
    check(
      report.transfers.length === 1 &&
        transfer?.kind === "contribution" &&
        transfer.to === port &&
        transfer.source === "radiation" &&
        transfer.origin.kind === "computed" &&
        transfer.origin.owner === sender &&
        transfer.revision === event.revision &&
        transfer.interval.start.value === tick - 1 &&
        transfer.interval.end.value === tick,
      "unaccounted exposure",
    );
    const amount = transfer.amount;
    check(
      typeof amount === "object" &&
        amount !== null &&
        "x" in amount &&
        typeof amount.x === "object" &&
        amount.x !== null &&
        "unit" in amount.x &&
        amount.x.unit === "N" &&
        "value" in amount.x &&
        amount.x.value === newtons,
      "wrong reported force",
    );
    return { transfer: transfer.id, event: event.id };
  }
  function acceptedStep(
    report: Advance,
    tick: number,
    newtons: number,
    kick: number,
    velocity: number,
  ) {
    const receipt = recorded(report, tick, newtons, velocity);
    const load = result(w.read(force));
    check(
      load.sampledAt === tick - 1 &&
        load.x.value === newtons &&
        result(w.read(impulse)) === kick &&
        result(w.read(speed)) === velocity,
      "uncommitted motion",
    );
    const entries = log.read();
    check(
      entries.length === 1 && entries[0]?.id === receipt.event,
      "cursor disagrees with report",
    );
    return receipt;
  }

  const elapse = (value: number) => w.time.elapse({ unit: "host ms", value });
  const before = w.revision;
  const first = elapse(grouped ? 250 : 100);
  if (!grouped) result(first);
  const failed = grouped ? first : elapse(150);
  check(
    !failed.accepted &&
      failed.cause === "provider refused" &&
      failed.target === (site === "sample" ? law : port) &&
      failed.error === reason &&
      !w.fault,
    "wrong refusal",
  );
  if (!grouped)
    check(
      failed.completed === 0 &&
        failed.tick.value === 1 &&
        !failed.occurrences.length &&
        !failed.transfers.length,
      "duplicated prefix",
    );
  // The accepted interval and its due sampling request each publish once.
  check(
    failed.revision === before + 2 && w.revision === failed.revision,
    "failed work published",
  );
  const prefix = acceptedStep(first, 1, 8, 0.8, 2.8);
  const due = result(w.inspect());
  const trigger = due.work.find((job) => job.owner === law)?.trigger;
  check(
    trigger?.kind === "input" && trigger.endpoint === requested,
    "lost exposure request",
  );
  const owed = w.time.backlog;
  check(
    w.time.tick.value === 1 &&
      owed === 1 &&
      w.time.remainder.decimal === "50" &&
      due.wake?.tick.value === 2 &&
      due.wake.delay.value === 0 &&
      !due.scheduled.length &&
      result(w.read(requested)) === 1 &&
      priors.join() === "2",
    "lost pending interval",
  );

  // Retry reads the accepted geometry. A refusal cannot cache the old offer.
  if (replaceArea) {
    const selected = result(w.read(surface));
    result(
      w.set(surface, { ...selected, projectedArea: { unit: "m²", value: 3 } }),
    );
  }
  const beforeRetry = w.revision;
  unavailable = false;
  const retry = elapse(0);
  result(retry);
  const suffix = replaceArea
    ? acceptedStep(retry, 2, 15, 1.5, 4.3)
    : acceptedStep(retry, 2, 10, 1, 3.8);
  check(
    prefix.event !== suffix.event &&
      prefix.transfer !== suffix.transfer &&
      retry.revision === beforeRetry + 1 &&
      priors.join() === "2,2.8" &&
      w.time.backlog === 0 &&
      w.time.remainder.decimal === "50" &&
      !w.time.wake &&
      !log.read().length,
    "retry repeated a committed step",
  );
  result(w.dispose());
  // The host can still account for the first interval from its original report.
  const retained = recorded(first, 1, 8, 2.8);
  check(
    retained.event === prefix.event && retained.transfer === prefix.transfer,
    "lost accepted prefix",
  );
}

for (const site of ["sample", "receiver"] as const) {
  run(site, true);
  run(site, false);
  run(site, true, true);
}
