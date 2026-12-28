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
