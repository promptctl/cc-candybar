import {
  accepted,
  createTimedWorld,
  current,
  drawEvents,
  installSampleStock,
  restore,
  sampleStock,
} from "@promptctl/candymotion";
import { ms, step } from "./drive.js";
import { result } from "./result.js";

function check(condition: unknown, message: string): asserts condition {
  if (!condition) throw Error(message);
}
const scope = Symbol(),
  plate = Symbol();
const strike = { name: "strike", occurrence: 0 };
const names = Array.from({ length: 108 }, (_, i) =>
  String.fromCharCode(97 + i),
);
const small = sampleStock(plate, "plate", names);
const large = sampleStock(
  plate,
  "plate",
  [...names, ...names.map((n) => "extra" + n)].reverse(),
);
for (const name of names) {
  check(
    small.draw(813, small.member(name)!, strike) ===
      large.draw(813, large.member(name)!, strike),
    "order changed flaw",
  );
}
const a = small.member("a")!;
const flaw = small.draw(813, a, strike);
// Independently computed with struct.pack('<BI',1,813), counted UTF-16LE
// fields, <BQ ordinals and modulo 2^32 arithmetic (FNV state 1961517783).
check(flaw * 2 ** 32 === 0x311e8542, "changed draw format");
function inactive(run: () => unknown) {
  try {
    run();
  } catch (e) {
    if (e instanceof RangeError) return;
    throw e;
  }
  throw Error("accepted a foreign or retired member");
}
inactive(() => large.draw(813, a, strike));
const bins = new Uint32Array(16);
for (let occurrence = 0; occurrence < 16384; ++occurrence) {
  const delayMs = 80 * small.draw(813, a, { name: "entrance", occurrence });
  bins[Math.floor(delayMs / 5)]++;
}
check(
  bins.every((n) => Math.abs(n - 1024) < 150),
  "biased or repeated delay",
);

const w = createTimedWorld(scope, step);
const [stock, change, count, hit, other, flash] = result(
  w.edit(
    (d) =>
      [
        ...installSampleStock(d, plate, "plate", ["a", "b"]),
        ...drawEvents(d, "strike"),
        ...drawEvents(d, "flash"),
      ] as const,
  ),
);
const before = result(w.read(stock)),
  old = before.member("a")!;
export function rejectedWrites() {
  // @ts-expect-error Stage membership edits through the issuing receiver.
  w.set(stock, small);
  // @ts-expect-error Historical counts cannot spend the next occurrence.
  w.set(count, 2);
}
const replace = (list: readonly string[]) => [...list];
check(
  !w.edit((d) => {
    d.submit(hit, "tap", true);
    d.submit(change, "replace", ["a", "a"], replace);
  }).accepted,
  "duplicate stock accepted",
);
result(w.edit((d) => d.submit(change, "remove", ["b"], replace)));
result(w.time.advance(1));
check(result(w.read(count)) === 0, "refused edit consumed an event");
inactive(() => result(w.read(stock)).draw(813, old, strike));
result(
  w.edit((d) => {
    d.submit(hit, "tap", true);
    d.submit(hit, "tap", true);
    d.submit(change, "return", ["b", "a"], replace);
  }),
);
const checkpoint = result(
  w.checkpoint({ version: "draw", guarantee: "exact" }),
);
result(w.dispose());
function branch(veto: boolean) {
  const {
    world,
    bindings: [stockNow, total, taps, lights, editsNow],
  } = result(
    restore(checkpoint, scope, "draw", (d, pair) => {
      const [state, edits] = installSampleStock(d, plate, "plate", []);
      const [n, h] = drawEvents(d, "strike"),
        [m, f] = drawEvents(d, "flash");
      pair(change, edits);
      pair(other, m);
      pair(flash, f);
      return [
        pair(stock, state),
        pair(count, n),
        pair(hit, h),
        f,
        edits,
      ] as const;
    }),
  );
  const reader = result(world.subscribe(taps));
  let fail = veto,
    calls = 0;
  result(
    world.edit((d) => {
      const value = d.install({ id: Symbol(), initial: 0 });
      d.derive(
        value,
        (n: number) => {
          ++calls;
          if (n === 2 && fail) throw Error("late refusal");
          return n;
        },
        [0],
        [current(total)],
        (n) => n,
      );
    }),
  );
  if (veto) {
    check(
      !world.time.elapse(ms(10)).accepted &&
        result(world.read(total)) === 0 &&
        !reader.read().length &&
        !result(world.read(stockNow)).member("a"),
      "leaked proposal",
    );
    fail = false;
  }
  result(world.time.elapse(ms(veto ? 0 : 10)));
  const now = result(world.read(stockNow));
  const id = now.member("a")!;
  check(
    id && id !== old && now.member("b") === before.member("b"),
    "wrong admission",
  );
  inactive(() => now.draw(813, old, strike));
  const events = reader.read().map((e) => {
    if (e.kind !== "occurrence") throw Error("lost hit");
    return e.payload;
  });
  check(
    events.join() === "0,1" && result(world.read(total)) === 2,
    "lost multiplicity",
  );
  result(world.edit((d) => d.submit(editsNow, "reorder", ["a", "b"], replace)));
  result(world.time.advance(1));
  check(
    result(world.read(stockNow)) === now,
    "reorder replaced the observed membership",
  );
  const prior = calls;
  result(world.edit((d) => d.submit(lights, "other", true)));
  result(world.time.advance(1));
  check(calls === prior && !world.time.wake, "unrelated work");
  const samples = events.map((occurrence) =>
    now.draw(813, id, { name: "strike", occurrence }),
  );
  check(samples[0] !== flaw && samples[1] !== samples[0], "reused draw");
  result(world.dispose());
  return samples.join();
}
check(branch(true) === branch(false), "retry diverged");

// A routed producer and a direct edit cannot both replace the same set.
const concurrent = createTimedWorld(scope, step);
const [inventory, port] = result(
  concurrent.edit((d) => installSampleStock(d, plate, "plate", ["a"])),
);
const feed = result(concurrent.install({ id: Symbol(), initial: "c" }));
const [route] = result(
  concurrent.edit(
    (d) =>
      [
        d.contribute(
          port,
          { source: "provider", decide: () => "once" },
          (name: string): readonly string[] => [name],
          ["key"],
          { key: accepted(feed) },
          (name) => name,
          replace,
        ),
      ] as const,
  ),
);
result(concurrent.edit((d) => d.submit(port, "author", ["b"], replace)));
check(
  !concurrent.time.advance(1).accepted &&
    result(concurrent.read(inventory)).member("a"),
  "two replacements silently chose a winner",
);
result(concurrent.withdraw(route));
result(concurrent.time.advance(1));
check(
  result(concurrent.read(inventory)).member("b"),
  "lost queued replacement",
);
result(concurrent.dispose());
