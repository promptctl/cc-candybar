import {
  accepted,
  createTimedWorld,
  type Response,
  type Respond,
} from "@promptctl/candymotion";
import { step } from "./drive.js";
import { result } from "./result.js";
const scope = Symbol();
const w = createTimedWorld(scope, step);
const value = (initial: number) => result(w.install({ id: Symbol(), initial }));
const x = value(0),
  y = value(0);
const seen: string[] = [];
const replies: Response[] = [];
const callbacks: Respond<typeof scope>[] = [];
function watch(name: string) {
  return result(
    w.watch(
      [accepted(x)],
      (n) => n,
      (sample) =>
        seen.push(
          [name, sample.result, sample.revision, sample.tick.value].join(),
        ),
    ),
  );
}
watch("A");
const driver = result(
  w.control(
    [accepted(x)],
    (n) => n,
    (s, respond) => {
      callbacks.push(respond);
      if (s.result >= 3 && s.result < 5) {
        const receipt = Object.freeze(respond((d) => d.set(x, s.result + 1)));
        if (receipt.outcome) throw Error("entered current delivery");
        replies.push(receipt);
      }
    },
  ),
);
watch("B");
seen.length = 0;
const trigger = w.set(x, 3);
result(trigger);
if (
  driver.failure ||
  trigger.revision !== 3 ||
  w.revision !== 5 ||
  seen.join("/") !== "A,3,3,0/B,3,3,0/A,4,4,0/B,4,4,0/A,5,5,0/B,5,5,0" ||
  replies.map((r) => r.outcome?.revision).join() !== "4,5"
)
  throw Error("response crossed delivery");
for (const send of callbacks) {
  let expired = false;
  try {
    send((d) => d.set(x, 99));
  } catch {
    expired = true;
  }
  if (!expired) throw Error("stale response");
}
let attempts = 0;
const same = result(
  w.control(
    [accepted(x)],
    (n) => n,
    (s, respond) => {
      if (++attempts < 6) respond((d) => d.set(x, s.result));
    },
  ),
);
if (attempts !== 1 || same.failure || result(w.read(x)) !== 5)
  throw Error("unchanged response did not settle");
same.unsubscribe();
const offline = value(3);
result(w.withdraw(offline));
const error = Error("failed listener");
const failed = result(
  w.watch(
    [accepted(x)],
    (n) => n,
    (s) => {
      if (s.result === 8) throw error;
    },
  ),
);
const once = result(
  w.control(
    [accepted(x)],
    (n) => n,
    (s, respond) => {
      if (s.result !== 8) return;
      replies.push(Object.freeze(respond((d) => d.set(offline, 1))));
      replies.push(
        respond(() => {
          throw error;
        }),
      );
      replies.push(respond((d) => d.set(y, 9)));
      once.unsubscribe();
      if (
        w.control(
          [accepted(x)],
          (n) => n,
          () => {},
        ).accepted
      )
        throw Error("reentered delivery");
    },
  ),
);
const before = w.revision;
const done = w.set(x, 8);
result(done);
if (
  failed.failure?.error !== error ||
  done.revision !== before + 1 ||
  result(w.read(y)) !== 9 ||
  replies
    .slice(2)
    .map((r) => r.outcome?.accepted)
    .join() !== "false,false,true"
)
  throw Error("response lost after cancellation");
const starts: number[] = [];
result(
  w.edit((d) => {
    d.evolve(
      [x],
      {
        initial: 0,
        evolve(p, n: number, interval) {
          starts.push(interval.start.value);
          return { next: p + 1, output: [n + 1], needs: [] };
        },
      },
      [0],
      [accepted(y)],
      (n) => n,
    );
  }),
);
result(
  w.control(
    [accepted(x)],
    (n) => n,
    (s, respond) => {
      if (s.result === 10) respond((d) => d.set(y, 12));
    },
  ),
);
const two = w.time.advance(2);
if (!two.accepted || result(w.read(x)) !== 13 || starts.join() !== "0,1")
  throw Error("response missed next interval");

for (const timed of [false, true]) {
  const stage = createTimedWorld(scope, step);
  const point = (initial: number) =>
    result(stage.install({ id: Symbol(), initial }));
  const input = point(1),
    output = point(0),
    response = point(0);
  const samples: number[] = [];
  result(
    stage.control(
      [accepted(output)],
      (n) => n,
      (sample, send) => {
        if (sample.result === 1) {
          samples.push(sample.revision);
          send((d) => d.set(response, 2));
        }
      },
    ),
  );
  result(
    stage.edit((d) => {
      if (timed)
        d.evolve(
          [output],
          {
            initial: 0,
            evolve(p, n: number) {
              return {
                next: p + 1,
                output: [n],
                needs: [],
                occurrences: ["done"],
              };
            },
          },
          [0],
          [accepted(input)],
          (n) => n,
        );
      else d.derive(output, Number, [0], [accepted(input)], (n) => n);
    }),
  );
  const before = stage.revision;
  const interval = timed ? stage.time.advance(3) : undefined;
  const completed = interval ?? stage.calculate();
  if (
    !completed.accepted ||
    completed.revision !== before + 1 ||
    samples.join() !== String(completed.revision) ||
    (interval &&
      (interval.tick.value !== 3 ||
        interval.occurrences[0]?.revision !== completed.revision)) ||
    result(stage.read(response)) !== 2 ||
    stage.revision !== before + 2
  )
    throw Error("response relabelled its cause");
}

const mirrors = createTimedWorld(scope, step);
const cell = () => result(mirrors.install({ id: Symbol(), initial: 2 }));
const a = cell(),
  b = cell();
const submitted: Response[] = [];
function mirror(from: typeof a, to: typeof a) {
  return result(
    mirrors.control(
      [accepted(from)],
      (n) => n,
      (s, send) => {
        if (submitted.length >= 12) throw Error("cycle escaped");
        submitted.push(send((d) => d.set(to, s.result)));
      },
    ),
  );
}
const left = mirror(a, b),
  right = mirror(b, a);
submitted.length = 0;
const original = mirrors.edit((d) => {
  d.set(a, 1);
  d.set(b, 0);
});
const failures = submitted.filter(
  (r) =>
    r.outcome && !r.outcome.accepted && r.outcome.cause === "repeated response",
);
if (
  !original.accepted ||
  !left.failure ||
  !right.failure ||
  submitted.length >= 12 ||
  failures.length !== 2 ||
  failures.some(
    ({ outcome }) =>
      outcome && !outcome.accepted && typeof outcome.target === "function",
  ) ||
  mirrors.time.tick.value !== 0
)
  throw Error("immediate cycle");
const steps: Response[] = [];
let remaining = 40;
const progress = result(
  mirrors.control(
    [accepted(a)],
    (n) => ({ n }),
    (s, send) => {
      if (remaining)
        steps.push(send((d) => d.set(a, 1 - s.result.n), remaining--));
    },
  ),
);
if (
  progress.failure ||
  steps.length !== 40 ||
  steps.some((r) => !r.outcome?.accepted)
)
  throw Error("lost progressing response");
const sameAction = () => undefined;
const distinct: Response[] = [];
result(
  mirrors.control([accepted(a)], Number, (_, respond) =>
    distinct.push(respond(sameAction), respond(sameAction)),
  ),
);
if (
  distinct.length !== 2 ||
  distinct[0]?.outcome?.revision === distinct[1]?.outcome?.revision
)
  throw Error("coalesced submissions");

const closing = createTimedWorld(scope, step);
const target = result(closing.install({ id: Symbol(), initial: 0 }));
result(
  closing.control([accepted(target)], Number, (s, send) => {
    if (s.result === 1)
      send(() => {
        result(closing.dispose());
      });
  }),
);
result(
  closing.edit((d) => {
    d.evolve(
      [target],
      {
        initial: 0,
        evolve(p, n: number) {
          return {
            next: p + 1,
            output: [n + 1],
            needs: [{ kind: "advance", cause: "live" }],
            occurrences: [1],
          };
        },
      },
      [0],
      [accepted(target)],
      (n) => n,
    );
  }),
);
const ended = closing.time.advance(8);
if (
  ended.accepted ||
  ended.cause !== "disposed world" ||
  ended.completed !== 1 ||
  ended.occurrences.length !== 1 ||
  closing.time.tick.value !== 1
)
  throw Error("idle span after disposal");

for (const elapsed of [true, false]) {
  const world = createTimedWorld(scope, step);
  const create = () => result(world.install({ id: Symbol(), initial: 0 }));
  const trigger = create(),
    coefficient = create(),
    extra = create(),
    out = create();
  const readings: number[] = [];
  result(
    world.edit((d) => {
      d.evolve(
        [out],
        {
          initial: 0,
          evolve(p, n: number) {
            readings.push(n);
            return { next: p + n, output: [p + n], needs: [] };
          },
        },
        [0],
        [accepted(coefficient)],
        (v) => v,
      );
    }),
  );
  const receipts: Response[] = [];
  result(
    world.control([accepted(trigger)], Number, (s, respond) => {
      if (!s.result) return;
      receipts.push(
        respond(() => {
          result(world.set(extra, 1));
          const nested = elapsed
            ? world.time.elapse({ unit: "host ms", value: 15 })
            : world.time.advance(1);
          if (nested.accepted || nested.cause !== "responses in progress")
            throw Error("advanced with pending input");
        }),
      );
      receipts.push(respond((d) => d.set(coefficient, 7)));
    }),
  );
  result(world.set(trigger, 1));
  if (
    receipts.length !== 2 ||
    receipts.some((r) => !r.outcome?.accepted) ||
    world.time.tick.value !== 0 ||
    world.time.backlog ||
    world.time.remainder.decimal !== "0" ||
    result(world.read(extra)) !== 1 ||
    readings.length
  )
    throw Error("spent a nested clock budget");
  result(world.time.advance(1));
  if (readings.join() !== "7" || result(world.read(out)) !== 7)
    throw Error("late controller input");
}
