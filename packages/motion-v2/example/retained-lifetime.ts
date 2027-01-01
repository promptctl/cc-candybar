import {
  RasterUpload,
  materialFrame,
  retained,
  samplePosition,
  sameWorldPoint,
  stripePhase,
  type CommittedPosition,
} from "@promptctl/candymotion";

function check(ok: unknown, reason: string): asserts ok {
  if (!ok) throw Error(reason);
}

const time = (value: number) => ({ unit: "simulation ms" as const, value });
const id = Symbol("lit stripe");
function committed(x: number, t: number): CommittedPosition {
  return { id, at: time(t), point: { frame: "world", x, y: 0 } };
}
const band = stripePhase(committed(0, 0).point, { unit: "m", value: 1 });
const still = samplePosition(committed(7, 0), committed(7, 20), time(1));
check(
  still.point.x === 7 && band(still.point) === 0,
  "stationary stripe crossed a seam",
);

const frame = Symbol("sheet"),
  stock = materialFrame({ frame, x: 0, y: 0 }, 1);
const point = (x: number) =>
  stock.world({ frame, x, y: 0 }, { x: 2 ** 56, y: 0, angle: 0 });
const from = { id, point: point(0.25), at: time(0) };
const to = { id, point: point(0.75), at: time(20) };
check(
  from.point.x === to.point.x && !sameWorldPoint(from.point, to.point),
  "distinct retained positions",
);
for (const [t, x] of [
  [5, 0.375],
  [15, 0.625],
] as const) {
  const sample = samplePosition(from, to, time(t));
  check(
    sameWorldPoint(sample.point, point(x)) &&
      sample.at.value === t &&
      band(sample.point) === x,
    "lost retained offset",
  );
}
const other = Symbol("new admission");
const changed = samplePosition(from, { ...to, id: other }, time(5));
check(
  changed.id === other &&
    changed.at.value === 20 &&
    sameWorldPoint(changed.point, to.point),
  "new admission on the same row",
);

// [LAW:no-ambient-temporal-coupling] The previous resource is still live at
// upload. Its release can end the next resource before the caller receives it.
for (const operation of ["close", "prune", "replace"] as const) {
  const key = Symbol(),
    released: number[] = [];
  const cache = retained<symbol, number, number>((n) => {
    released.push(n);
    if (n !== 1) return;
    if (operation === "close") cache.dispose();
    if (operation === "prune") cache.keep([]);
    if (operation === "replace") cache.get(key, 3, () => 3);
  });
  cache.get(key, 1, () => 1);
  let refused = false;
  try {
    cache.get(key, 2, () => 2);
  } catch {
    refused = true;
  }
  check(refused && released.join() === "1,2", "a released upload escaped");
  if (operation === "replace")
    check(cache.get(key, 3, () => 4) === 3, "lost replacement");
  cache.dispose();
  check(
    released.join() === (operation === "replace" ? "1,2,3" : "1,2"),
    "duplicate release",
  );
}

for (const close of [true, false]) {
  const failure = Error("first release failed");
  const released: number[] = [];
  const cache = retained<symbol, number, number>((n) => {
    released.push(n);
    if (n === 1) throw failure;
  });
  cache.get(Symbol(), 1, () => 1);
  cache.get(Symbol(), 1, () => 2);
  let reported: unknown;
  try {
    if (close) cache.dispose();
    else cache.keep([]);
  } catch (error) {
    reported = error;
  }
  check(
    reported === failure && released.join() === "1,2",
    "failure stranded a peer",
  );
  cache.dispose();
  check(released.length === 2, "retried a finished release");
}

// An author can revise a texture without changing the device handle.
const updated = new Uint8Array([1]);
const cache = retained<symbol, number, Uint8Array>((handle) => {
  handle.fill(0);
});
cache.get(id, 1, () => updated);
const same = cache.get(id, 2, () => updated.fill(2));
check(same[0] === 2, "the replacement is still the current handle");
cache.dispose();
check(updated[0] === 0, "the last reference releases the handle");

// An update in place may lose its entry while a replacement is prepared.
// The newer entry owns its own upload and a retired one has no owner left.
function upload() {
  return new RasterUpload({
    x: 0,
    y: 0,
    width: 1,
    height: 1,
    pixels: new Uint8Array([40]),
  });
}
for (const operation of ["prune", "close", "replace"] as const) {
  const released: symbol[] = [];
  const textures = retained<symbol, number, RasterUpload>((texture) => {
    released.push(texture.id);
    check(texture.live, "retired twice");
    texture.dispose();
  });
  const previous = textures.get(id, 1, upload);
  check(
    textures.get(id, 2, () => previous) === previous && previous.live,
    "ordinary in-place update",
  );
  let refused = false;
  let successor: RasterUpload | undefined;
  try {
    textures.get(id, 3, () => {
      if (operation === "prune") textures.keep([]);
      if (operation === "close") textures.dispose();
      if (operation === "replace") successor = textures.get(id, 4, upload);
      return previous;
    });
  } catch {
    refused = true;
  }
  check(
    refused &&
      !previous.live &&
      released.length === 1 &&
      released[0] === previous.id,
    "stale in-place upload escaped",
  );
  if (operation === "replace") {
    const current = textures.get(id, 4, upload);
    check(current === successor && current.live, "lost the newer upload");
  }
  textures.dispose();
  check(
    released.slice().length === (operation === "replace" ? 2 : 1),
    "wrong release count",
  );
}

// Synchronous release is enforced at both the type and JavaScript boundaries.
const abandoned = retained<symbol, number, string>(
  // @ts-expect-error Retained resource cleanup must complete synchronously.
  async (value) => {
    await Promise.resolve(value);
    throw Error("cleanup");
  },
);
let abandonedError: unknown;
try {
  abandoned.get(id, 1, () => {
    abandoned.dispose();
    return "unused";
  });
} catch (error) {
  abandonedError = error;
}
check(
  abandonedError instanceof TypeError,
  "abandoned acquisition skipped synchronous release",
);
for (const close of [true, false]) {
  const released: number[] = [];
  const asyncRelease = async (n: number) => {
    released.push(n);
    if (n === 1) {
      await Promise.resolve(n);
      throw Error("async cleanup failed");
    }
  };
  const asyncCache = retained<symbol, number, number>(
    asyncRelease as unknown as (value: number) => undefined,
  );
  asyncCache.get(Symbol(), 1, () => 1);
  asyncCache.get(Symbol(), 1, () => 2);
  let reported: unknown;
  try {
    if (close) asyncCache.dispose();
    else asyncCache.keep([]);
  } catch (error) {
    reported = error;
  }
  check(
    reported instanceof AggregateError &&
      reported.errors.length === 2 &&
      reported.errors.every((e) => e instanceof TypeError) &&
      released.join() === "1,2",
    "async disposer must reject synchronously and still release peers",
  );
  asyncCache.dispose();
  check(released.length === 2, "retried an async release");
}
{
  const released: number[] = [];
  const mixed = retained<symbol, number, number>(((n: number) => {
    released.push(n);
    if (n === 1)
      return Promise.resolve(n).then(() => {
        throw Error("async peer cleanup failed");
      });
    return undefined;
  }) as unknown as (value: number) => undefined);
  mixed.get(Symbol(), 1, () => 1);
  mixed.get(Symbol(), 1, () => 2);
  let reported: unknown;
  try {
    mixed.dispose();
  } catch (error) {
    reported = error;
  }
  check(
    reported instanceof TypeError && released.join() === "1,2",
    "single async disposer must throw TypeError and still release synchronous peer",
  );
}
{
  const key = Symbol();
  const asyncReplace = retained<symbol, number, number>((async (n: number) => {
    await Promise.resolve(n);
    throw Error("async replace cleanup failed");
  }) as unknown as (value: number) => undefined);
  asyncReplace.get(key, 1, () => 1);
  let reported: unknown;
  try {
    asyncReplace.get(key, 2, () => 2);
  } catch (error) {
    reported = error;
  }
  check(
    reported instanceof TypeError,
    "async replacement release must throw TypeError",
  );
}
