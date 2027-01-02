import assert from "node:assert/strict";

/** @template T @param {import("../src/index.js").Outcome<T>} outcome @returns {T} */
function take(outcome) {
  if (!outcome.accepted) throw Error(outcome.cause);
  return outcome.result;
}

/**
 * Exercise the published API across independently loaded module graphs.
 * @param {readonly [typeof import("../src/index.js"), typeof import("../src/index.js")]} core
 * @param {readonly [typeof import("../src/rapier.js"), typeof import("../src/rapier.js")]} native
 */
export function verifyFractureCopies(core, native) {
  const R = native[0].loadRapier;
  return R().then((rapier) => {
    for (const assembly of native)
      for (const response of native)
        for (const spray of native)
          for (const producer of core)
            for (const automatic of [false, true]) {
              const world = core[0].createTimedWorld(Symbol(), {
                unit: "simulation ms",
                value: 10,
              });
              const stock = Symbol(),
                a = Symbol(),
                b = Symbol(),
                box = Symbol();
              /** @returns {import("../src/index.js").Point<typeof stock>} */
              const at = (x, y) => ({ frame: stock, x, y });
              const sheet = new producer.Region(stock, [
                [at(0, 0), at(4, 0), at(4, 2), at(0, 2)],
              ]);
              /** @type {Array<import("../src/rapier.js").Body>} */
              const plates = [
                {
                  id: a,
                  x: 2,
                  y: 1,
                  shape: { kind: "plate", region: sheet, metresPerUnit: 1 },
                  motion: { kind: "dynamic", density: 1, vx: 1 },
                },
              ];
              if (!automatic)
                plates.push({
                  id: b,
                  x: 12,
                  y: 1,
                  shape: { kind: "plate", region: sheet, metresPerUnit: 1 },
                  motion: { kind: "dynamic", density: 1, vx: 1 },
                });
              const [parts, loads] = take(
                world.edit((d) =>
                  assembly.assembly(d, rapier, {
                    gravity: { x: 0, y: 0 },
                    bodies: [
                      ...plates,
                      automatic
                        ? {
                            id: box,
                            x: 1,
                            y: 2.5,
                            shape: {
                              kind: "box",
                              halfWidth: 0.1,
                              halfHeight: 0.1,
                            },
                            motion: {
                              kind: "dynamic",
                              density: 25,
                              vx: 1,
                              vy: -10,
                            },
                          }
                        : {
                            id: box,
                            x: 30,
                            y: 10,
                            shape: {
                              kind: "box",
                              halfWidth: 0.1,
                              halfHeight: 0.1,
                            },
                            motion: { kind: "fixed" },
                          },
                    ],
                  }),
                ),
              );
              const frame = () => take(world.read(parts));
              const ids = (automatic ? [a] : [a, b]).map((id) =>
                frame().member(id),
              );
              assert.ok(ids.every(Boolean));
              const source = take(producer.emitter(world));
              const ordinary = frame().member(box);
              assert.ok(ordinary);
              assert.equal(
                spray.sprayOnBreak(world, source.grains, parts, ordinary)
                  .accepted,
                false,
              );
              for (const id of ids) {
                assert.ok(id);
                take(
                  spray.sprayOnBreak(world, source.grains, parts, id, 1, {
                    aim: "world",
                    speed: { unit: "m/s", value: 0 },
                    directions: [[1, 0]],
                  }),
                );
                if (automatic)
                  take(
                    response.breakOnImpact(
                      world,
                      parts,
                      loads,
                      id,
                      sheet,
                      { unit: "N s", value: 1 },
                      { kind: "through", direction: [0, 1] },
                    ),
                  );
                else {
                  const split = response.onCarrier(
                    id,
                    producer.dividePlate(sheet, at(1, 0), at(1, 2)),
                  );
                  take(
                    world.edit((d) =>
                      d.submit(
                        loads,
                        "score",
                        response.separating(split),
                        response.captureLoad,
                      ),
                    ),
                  );
                }
              }
              take(world.time.advance(automatic ? 6 : 1));
              const flight = () => take(world.read(source.grains.state));
              assert.equal(flight().member(0), undefined);
              take(world.time.advance(1));
              for (let i = 0; i < ids.length; i++)
                assert.ok(flight().member(i));
              take(world.time.advance(1));
              assert.equal(flight().member(ids.length), undefined);
              for (const id of ids) {
                assert.ok(id);
                assert.equal(
                  spray.sprayOnBreak(world, source.grains, parts, id).accepted,
                  false,
                );
              }
              take(world.dispose());
            }
  });
}
