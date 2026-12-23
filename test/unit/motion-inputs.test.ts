import { observable, runInAction } from "mobx";
import { MotionError, signal, type Reading, type Stop } from "../../packages/motion/src/contract";
import { events } from "../../packages/motion/src/events";
import { groups } from "../../packages/motion/src/groups";
import { observe } from "../../packages/motion/src/mobx";
import { follow, kick } from "../../packages/motion/src/rules";
import { impulse, type Impulse } from "../../packages/motion/src/values";
import { timeline } from "../../packages/motion/src/time";

test("a nested occurrence uses its own listeners, with no replay or skipped peers after a throw", () => {
  const pushes = events<number>();
  const order: string[] = [];
  pushes.listen((value) => {
    order.push("a" + value);
    if (value === 1) {
      stop();
      pushes.listen((i) => order.push("c" + i));
      pushes.emit(2);
      throw Error("observer");
    }
  });
  const stop = pushes.listen((value) => order.push("b" + value));
  expect(() => pushes.emit(1)).toThrow("observer");
  pushes.emit(3);
  expect(order).toEqual(["a1", "b1", "a2", "c2", "a3", "c3"]);
});

test("two registrations of one callback have independent lifetimes", () => {
  const source = events<string>();
  const seen: string[] = [];
  const read = (value: string) => seen.push(value);
  const a = source.listen(read);
  const b = source.listen(read);
  source.emit("job");
  a();
  a();
  source.emit("job");
  b();
  source.emit("job");
  expect(seen).toEqual(["job", "job", "job"]);
});

test("a failed MobX reading can recover to the same value, and stops observing", () => {
  const status = observable({ current: 1, healthy: true });
  let reads = 0;
  const live = observe(() => {
    reads++;
    if (!status.healthy) throw Error("offline");
    return status.current;
  });
  const seen: Array<number | string> = [];
  const stop = live.subscribe(() => {
    try {
      seen.push(live.get());
    } catch (error) {
      seen.push((error as Error).message);
    }
  });
  runInAction(() => {
    status.current = 2;
    status.current = 1;
  });
  runInAction(() => {
    status.healthy = false;
  });
  runInAction(() => {
    status.healthy = true;
  });
  stop();
  const done = reads;
  runInAction(() => {
    status.current = 4;
  });
  expect(seen).toEqual(["offline", 1]);
  expect(reads).toEqual(done);
});

test("a batch fixes only its world's date and releases that instant even when a callback throws", () => {
  let now = 0;
  const clock = { now: () => ++now };
  const a = timeline(clock),
    b = timeline(clock);
  const dates: number[] = [];
  expect(() =>
    a.batch(() => {
      dates.push(a.now());
      a.batch(() => dates.push(b.now(), a.now()));
      throw Error("stop");
    }),
  ).toThrow("stop");
  expect([...dates, a.now()]).toEqual([1, 2, 1, 3]);
  now = 0;
  expect(() => a.now()).toThrow(MotionError);
});

function fixture() {
  const deliveries: string[][] = [];
  const faults: object[] = [];
  const rules = groups<string>({
    apply: () => false,
    published(changed) {
      if (changed) throw Error("Unexpected wake");
    },
    fault(source) {
      faults.push(source);
    },
    deliver(_source, keys) {
      deliveries.push([...keys]);
      return () => {};
    },
  });
  return { rules, deliveries, faults };
}

test("a conflict on a waiting key cannot leave a partial candidate or revoke an unrelated group", () => {
  const { rules, deliveries, faults } = fixture();
  const a = events<Impulse>(),
    b = events<Impulse>();
  const mode = signal(0);
  const release = rules.use(follow("unmeasured"));
  expect(() => rules.use(kick("leak", a), follow("unmeasured"))).toThrow(MotionError);
  const stop = rules.select(mode, (n) => (n === 0 ? [kick("old", a)] : [kick("new", b), follow("unmeasured")]));
  rules.use(kick("peer", a));
  mode.set(1);
  a.emit(impulse(1, 0));
  b.emit(impulse(1, 0));
  release();
  mode.set(2);
  a.emit(impulse(1, 0));
  b.emit(impulse(1, 0));
  stop();
  stop();
  mode.set(0);
  a.emit(impulse(1, 0));
  b.emit(impulse(1, 0));
  rules.dispose();
  a.emit(impulse(1, 0));
  expect(deliveries).toEqual([["old", "peer"], ["peer"], ["new"], ["peer"]]);
  expect(faults).toEqual([mode]);
});

test("an older selection cannot undo a reentrant update or a stop during selection", () => {
  const { rules, deliveries } = fixture();
  const source = events<Impulse>();
  const mode = signal(0);
  const stop: Stop = rules.select(mode, (n) => {
    if (n === 1) mode.set(2);
    if (n === 3) stop();
    return [kick(String(n), source)];
  });
  mode.set(1);
  source.emit(impulse(1, 0));
  mode.set(3);
  source.emit(impulse(1, 0));
  expect(deliveries).toEqual([["2"]]);
});

test("a selector that tears down its own world and throws releases its reading exactly once", () => {
  const { rules } = fixture();
  let stops = 0;
  const input = {
    get: () => 0,
    subscribe: () => () => {
      stops++;
    },
  };
  expect(() =>
    rules.select(input, () => {
      rules.dispose();
      throw Error("unmounted");
    }),
  ).toThrow("unmounted");
  expect(stops).toBe(1);
});

test("rollback and disposal release each acquired reading once and foreclose late notifications", () => {
  const { rules } = fixture();
  let live = 0,
    reads = 0;
  const later: Stop[] = [];
  const input: Reading<string> = {
    get: () => {
      reads++;
      return "job";
    },
    subscribe(refresh) {
      later.push(refresh);
      live++;
      return () => {
        live--;
      };
    },
  };
  const stop = rules.select(input, (key) => [follow(key)]);
  expect(() => rules.select(input, (key) => [follow(key)])).toThrow(MotionError);
  expect(live).toBe(1);
  rules.dispose();
  stop();
  for (const refresh of later) refresh();
  expect(live).toBe(0);
  // The second selection uses the same accepted reading even during admission.
  expect(reads).toBe(1);
  expect(() => rules.select(input, () => [])).toThrow(MotionError);
});
