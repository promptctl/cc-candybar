import assert from "node:assert/strict";
import test from "node:test";
import {
  accepted,
  ballistic,
  createTimedWorld,
  dividePlate,
  emitter,
  flight,
  plateFrame,
  Region,
} from "@promptctl/candymotion";
import {
  assembly,
  breakOnImpact,
  captureLoad,
  fractureSites,
  loadRapier,
  mountedEmitter,
  onCarrier,
  separating,
  sprayOnBreak,
} from "@promptctl/candymotion/rapier";

const native = await loadRapier();
/** @template T @param {import("../src/index.js").Outcome<T>} outcome @returns {T} */
function take(outcome) {
  if (!outcome.accepted) throw Error(outcome.cause);
  return outcome.result;
}
/** @template T @param {T | undefined} v @returns {T} */
function present(v) {
  assert.notEqual(v, undefined);
  return /** @type {T} */ (v);
}
const close = (a, b) => assert.ok(Math.abs(a - b) < 3e-6, `${a} != ${b}`);
const q = (unit, value) => ({ unit, value });
const stock = Symbol("stock");
/** @returns {import("../src/index.js").Point<typeof stock>} */
const at = (x, y) => ({ frame: stock, x, y });
const sheet = new Region(stock, [[at(0, 0), at(4, 0), at(4, 2), at(0, 2)]]);
const straight = {
  aim: /** @type {const} */ ("world"),
  speed: { unit: /** @type {const} */ ("m/s"), value: 2 },
  directions: /** @type {const} */ ([[1, 0]]),
};
const elapsed = (value) => ({ unit: /** @type {const} */ ("host ms"), value });

function scene({ automatic = true, spray = true, custom = true } = {}) {
  const world = createTimedWorld(Symbol(), q("simulation ms", 10));
  const tile = Symbol("tile"),
    hammer = Symbol("hammer"),
    spare = Symbol("spare");
  const [parts, loads] = take(
    world.edit((d) =>
      assembly(d, native, {
        gravity: { x: 0, y: 0 },
        bodies: [
          {
            id: tile,
            x: 2,
            y: 1,
            shape: { kind: "plate", region: sheet, metresPerUnit: 1 },
            motion: { kind: "dynamic", density: 1 },
          },
          {
            id: hammer,
            x: 1,
            y: 2.5,
            shape: { kind: "box", halfWidth: 0.1, halfHeight: 0.1 },
            motion: { kind: "dynamic", density: 25, vx: 1, vy: -10 },
          },
          {
            id: spare,
            x: 20,
            y: 20,
            shape: { kind: "box", halfWidth: 0.1, halfHeight: 0.1 },
            motion: { kind: "fixed" },
          },
        ],
      }),
    ),
  );
  const frame = () => take(world.read(parts));
  const id = present(frame().member(tile));
  const other = present(frame().member(spare));
  const zero = /** @type {const} */ ({ unit: "m/s²", value: 0 });
  const population = take(
    world.edit((d) =>
      flight(
        d,
        Symbol(),
        ballistic({
          frame: "world",
          x: zero,
          y: { unit: "m/s²", value: -10 },
        }),
      ),
    ),
  );
  const sparks = take(emitter(world, population, { lifetime: "manual" }));
  const response = automatic
    ? take(
        breakOnImpact(
          world,
          parts,
          loads,
          id,
          sheet,
          { unit: "N s", value: 1 },
          { kind: "through", direction: [0, 1] },
        ),
      )
    : undefined;
  const install = () =>
    take(
      sprayOnBreak(
        world,
        sparks.grains,
        parts,
        id,
        1,
        custom ? straight : undefined,
      ),
    );
  if (spray) install();
  const cloud = () => take(world.read(sparks.grains.state));
  const snapshot = () => {
    const f = frame();
    const plan = response && take(world.evaluate(response.plan));
    const ids = plan
      ? plan.split.division.parts.map((p) => f.member(plan.split.key(p.id)))
      : [id];
    const rigid = ids
      .map((i) => i && f.get(i))
      .map((p) => p && [p.x, p.y, p.angle, p.vx, p.vy, p.spin]);
    const grain = cloud().member(0);
    const p = grain && cloud().get(grain);
    const v = grain && cloud().velocity(grain);
    return { rigid, grain: p && v && [p.x, p.y, v.xPerSecond, v.yPerSecond] };
  };
  return {
    world,
    parts,
    loads,
    id,
    other,
    sparks,
    response,
    frame,
    cloud,
    install,
    snapshot,
  };
}

test("accepted fracture captures the solved parent once, then launches and moves", () => {
  // Measure the intact solved parent at K, independently of the spray.
  const reference = scene({ spray: false });
  take(reference.world.time.advance(5));
  const plan = present(
    take(reference.world.evaluate(present(reference.response).plan)),
  );
  take(reference.world.edit((d) => present(reference.response).withdraw(d)));
  take(reference.world.time.advance(1));
  const parent = present(reference.frame().get(reference.id));
  const site = present(
    [
      ...fractureSites(plan.split, 1, 1, { kind: "shared", carrier: parent }),
    ][0],
  );
  close(site.at.x, 1.1424387426);
  close(site.at.y, 0.9679285569);
  close(site.velocity.xPerSecond, 0.1313085893);
  close(site.velocity.yPerSecond, -1.640844805);
  const s = scene();
  take(s.world.time.advance(6));
  assert.equal(s.frame().get(s.id), undefined);
  assert.equal(s.cloud().member(0), undefined);
  take(s.world.time.advance(1));
  const born = present(s.cloud().member(0));
  const p = present(s.cloud().get(born)),
    v = present(s.cloud().velocity(born));
  close(p.x, site.at.x);
  close(p.y, site.at.y);
  close(v.xPerSecond, site.velocity.xPerSecond + 2);
  close(v.yPerSecond, site.velocity.yPerSecond);
  take(s.world.time.advance(1));
  const moved = present(s.cloud().get(born));
  close(moved.x, p.x + v.xPerSecond * 0.01);
  close(moved.y, p.y + v.yPerSecond * 0.01 - 0.0005);
  take(reference.world.dispose());
  take(s.world.dispose());
});

test("default spray, late installation, independent button and no-spray rigid motion", () => {
  const withSpray = scene({ custom: false }),
    without = scene({ spray: false });
  take(withSpray.world.time.advance(7));
  take(without.world.time.advance(7));
  assert.deepEqual(withSpray.snapshot().rigid, without.snapshot().rigid);
  const grain = present(withSpray.cloud().member(0));
  const v = present(withSpray.cloud().velocity(grain));
  close(v.xPerSecond, 0.1313085893);
  close(v.yPerSecond, -1.640844805 + 2);
  take(without.world.time.advance(2));
  assert.equal(without.cloud().member(0), undefined);
  take(without.sparks.emit({ frame: "world", x: 30, y: 40 }, 1));
  take(without.world.time.advance(1));
  const p = present(without.cloud().get(present(without.cloud().member(0))));
  assert.deepEqual([p.x, p.y], [30, 40]);
  const late = scene({ spray: false });
  take(late.world.time.advance(6));
  assert.equal(late.install(), undefined);
  take(late.world.time.advance(2));
  assert.equal(late.cloud().member(0), undefined);
  take(late.world.dispose());
  take(withSpray.world.dispose());
  take(without.world.dispose());
});

test("vetoed solve and birth retain the accepted sample through edits and owed time", () => {
  function run({ veto = 0, edit = "none", views = 0, rate = 1 } = {}) {
    const s = scene();
    const readers = Array.from({ length: views }, () =>
      take(
        s.world.watch(
          // Passive readers can be attached and removed without owning the event.
          [accepted(s.sparks.grains.state, (f) => f, Object.is)],
          (f) => f,
          () => {},
        ),
      ),
    );
    const change = () => {
      if (edit === "rotate peer")
        take(
          s.world.set(s.parts, { kind: "rotate", id: s.other, angle: 0.75 }),
        );
      if (edit === "remove peer")
        take(s.world.set(s.parts, { kind: "remove", id: s.other }));
      if (
        edit === "rotate child" ||
        edit === "remove child" ||
        edit === "load child"
      ) {
        const plan = present(take(s.world.evaluate(present(s.response).plan)));
        const part = present(plan.split.division.parts[0]);
        const id = present(s.frame().member(plan.split.key(part.id)));
        if (edit === "rotate child")
          take(s.world.set(s.parts, { kind: "rotate", id, angle: 1.5 }));
        else if (edit === "remove child")
          take(s.world.set(s.parts, { kind: "remove", id }));
        else
          take(
            s.world.edit((d) =>
              d.submit(
                s.loads,
                "kick",
                {
                  target: { id, accepts: "N s" },
                  at: { frame: { local: id }, x: 0, y: 0 },
                  x: { unit: "N s", value: 0.5 },
                  y: { unit: "N s", value: 0 },
                },
                captureLoad,
              ),
            ),
          );
      }
    };
    const guard =
      veto === 7
        ? take(
            s.world.connect(
              [
                {
                  role: "guard",
                  accepts: (
                    /** @type {import("../src/index.js").Flight} */ f,
                  ) => !f.member(0),
                },
              ],
              {
                guard: s.sparks.grains.state,
              },
            ),
          )
        : veto
          ? take(
              s.world.connect(
                [
                  {
                    role: "guard",
                    accepts: (
                      /** @type {import("../src/rapier.js").AssemblyFrame} */ f,
                    ) =>
                      veto === 5
                        ? !f.contacts.some((c) => c.kind === "solved")
                        : !!f.get(s.id),
                  },
                ],
                { guard: s.parts },
              ),
            )
          : undefined;
    take(s.world.time.setRate(rate));
    let step;
    if (!veto && edit !== "none") {
      take(s.world.time.advance(6));
      change();
      step = s.world.time.elapse(elapsed(23 / rate));
    } else step = s.world.time.elapse(elapsed(83 / rate));
    if (veto) {
      assert.equal(step.accepted, false);
      assert.equal(s.world.time.tick.value, veto - 1);
      assert.equal(s.world.time.backlog, 9 - veto);
      take(s.world.withdraw(present(guard)));
    } else {
      take(step);
    }
    if (veto === 5 || veto === 6) {
      take(s.world.time.advance(7 - veto));
      change();
    } else if (veto === 7) change();
    if (veto) take(s.world.time.elapse(elapsed(0)));
    const result = s.snapshot();
    assert.ok(result.grain);
    assert.equal(s.world.time.tick.value, 8);
    readers.forEach((r) => r.unsubscribe());
    take(s.world.dispose());
    return result;
  }
  const baseline = run();
  for (const veto of [5, 6, 7]) assert.deepEqual(run({ veto }), baseline);
  for (const edit of [
    "rotate peer",
    "remove peer",
    "rotate child",
    "remove child",
    "load child",
  ]) {
    const clean = run({ edit });
    assert.deepEqual(clean.grain, baseline.grain);
    for (const veto of [5, 6, 7])
      assert.deepEqual(run({ veto, edit, views: 2 }), clean);
  }
  assert.deepEqual(run({ views: 2, rate: 0.045 }), baseline);
});

test("authored breaks each emit once and ordinary or unrelated bodies cannot subscribe", () => {
  const s = scene({ automatic: false, spray: false });
  const f = s.frame();
  const otherWorld = scene({ spray: false });
  assert.equal(
    sprayOnBreak(s.world, s.sparks.grains, s.parts, s.other).accepted,
    false,
  );
  assert.equal(
    sprayOnBreak(s.world, s.sparks.grains, s.parts, otherWorld.id).accepted,
    false,
  );
  assert.equal(
    sprayOnBreak(s.world, s.sparks.grains, s.parts, s.id, -1).accepted,
    false,
  );
  const split = onCarrier(s.id, dividePlate(sheet, at(1, 0), at(1, 2)));
  take(sprayOnBreak(s.world, s.sparks.grains, s.parts, s.id, 2, straight));
  take(
    s.world.edit((d) =>
      d.submit(s.loads, "score", separating(split), captureLoad),
    ),
  );
  take(s.world.time.advance(1));
  assert.equal(s.frame().get(s.id), undefined);
  assert.equal(s.cloud().member(0), undefined);
  take(s.world.time.advance(1));
  assert.ok(s.cloud().member(0) && s.cloud().member(1));
  take(s.world.time.advance(1));
  assert.equal(s.cloud().member(2), undefined);
  assert.equal(
    sprayOnBreak(s.world, s.sparks.grains, s.parts, s.id).accepted,
    false,
  );
  assert.equal(f.canReceive(s.id), true);
  take(s.world.dispose());
  take(otherWorld.world.dispose());
});

test("structural and inherited grain bindings retain their declared capabilities", () => {
  for (const form of ["plain", "proxy", "inherited", "spread"]) {
    const s = scene({ spray: false });
    const bound = take(
      emitter(s.world, [s.sparks.grains.state, s.sparks.grains.launches], {
        lifetime: "manual",
        limit: 1,
      }),
    );
    const pair = { state: bound.grains.state, launches: bound.grains.launches };
    const grains =
      form === "proxy"
        ? new Proxy(pair, {
            get(target, key, receiver) {
              if (!(key in target)) throw Error(String(key));
              return Reflect.get(target, key, receiver);
            },
          })
        : form === "inherited"
          ? Object.create(bound.grains)
          : form === "spread"
            ? { ...bound.grains }
            : pair;
    take(mountedEmitter(s.world, grains, s.parts, s.id));
    take(sprayOnBreak(s.world, grains, s.parts, s.id, 2, straight));
    const foreign = take(
      s.world.edit((d) =>
        flight(
          d,
          Symbol(),
          ballistic({
            frame: "world",
            x: q("m/s²", 0),
            y: q("m/s²", 0),
          }),
        ),
      ),
    );
    const revision = s.world.revision;
    assert.equal(
      sprayOnBreak(
        s.world,
        {
          ...bound.grains,
          state: foreign[0],
          launches: foreign[1],
        },
        s.parts,
        s.id,
      ).accepted,
      false,
    );
    assert.equal(s.world.revision, revision);
    take(s.world.time.advance(7));
    assert.ok(s.cloud().member(0));
    if (form === "inherited" || form === "spread") {
      const receipt = take(bound.read());
      assert.deepEqual([receipt.served, receipt.unserved], [1n, 1n]);
      assert.equal(s.cloud().member(1), undefined);
    } else assert.ok(s.cloud().member(1));
    take(s.world.dispose());
  }
});

test("an ambiguous pin can be assigned after a rejected break without changing the captured launch", () => {
  function run(side, retry) {
    const s = scene();
    take(s.world.time.advance(5));
    const plan = present(take(s.world.evaluate(present(s.response).plan)));
    const seam = present(plan.split.division.seams[0]);
    const mark = at(
      (seam.start.x + seam.end.x) / 2,
      (seam.start.y + seam.end.y) / 2,
    );
    assert.equal(plan.split.owner(mark), undefined);
    const placement = plateFrame(sheet, 1);
    const p = placement.world(mark, present(s.frame().get(s.id)));
    const key = Symbol("pin"),
      anchor = Symbol("anchor");
    take(
      s.world.set(s.parts, {
        kind: "add",
        body: {
          id: anchor,
          x: p.x,
          y: p.y,
          sensor: true,
          shape: { kind: "box", halfWidth: 0.01, halfHeight: 0.01 },
          motion: { kind: "fixed" },
        },
      }),
    );
    const fixed = present(s.frame().member(anchor));
    take(
      s.world.set(s.parts, {
        kind: "pin",
        key,
        contacts: false,
        a: placement.on(s.id, mark),
        b: { frame: { local: fixed }, x: 0, y: 0 },
      }),
    );
    const pin = present(s.frame().connection(key));
    if (retry) {
      const rejected = s.world.time.elapse(elapsed(10));
      assert.equal(rejected.accepted, false);
      assert.equal(s.world.time.tick.value, 5);
      assert.equal(s.cloud().member(0), undefined);
      assert.ok(s.frame().get(s.id));
    }
    const part = present(plan.split.division.parts[side]);
    take(
      s.world.set(s.parts, {
        kind: "follow",
        id: pin.id,
        split: plan.split,
        part: part.id,
        at: mark,
      }),
    );
    if (retry) take(s.world.time.elapse(elapsed(0)));
    else take(s.world.time.advance(1));
    assert.equal(s.world.time.tick.value, 6);
    take(s.world.time.advance(2));
    const result = s.snapshot();
    assert.ok(result.grain);
    take(s.world.dispose());
    return result;
  }
  const a = run(0, false),
    b = run(1, false);
  assert.deepEqual(run(0, true), a);
  assert.deepEqual(run(1, true), b);
  assert.deepEqual(a.grain, b.grain);
  assert.notDeepEqual(a.rigid, b.rigid);
});
