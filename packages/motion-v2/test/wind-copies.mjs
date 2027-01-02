import assert from "node:assert/strict";
/** @typedef {Parameters<typeof import("../src/index.js").wind>[1]} WindFlight */
function take(outcome) {
  if (!outcome.accepted && "error" in outcome) throw outcome.error;
  assert.ok(outcome.accepted, String(outcome.cause));
  return outcome.result;
}
/** @template {string} U @param {U} unit @param {number} value @returns {import("../src/index.js").Quantity<U>} */
const q = (unit, value) => ({ unit, value });
/** @returns {import("../src/index.js").Point<"world">} */
const at = (x) => ({ frame: "world", x, y: 0 });
/** @type {import("../src/index.js").Velocity} */
const velocity = { frame: "world", xPerSecond: 2, yPerSecond: 0 };
const zero = q("m/s²", 0);
const east = Symbol("east"),
  west = Symbol("west");
/** @param {typeof import("../src/index.js")} home @param {typeof import("../src/index.js")} remote */
export function verifyWindCopies(home, remote) {
  for (const host of [home, remote]) {
    for (const maker of [home, remote]) {
      for (const author of [home, remote]) {
        for (const layout of ["local", "first", "second"]) {
          const world = host.createTimedWorld(
            Symbol(),
            q("simulation ms", 125),
          );
          const law = host.ballistic({ frame: "world", x: zero, y: zero });
          /** @type {WindFlight} */
          let flight;
          if (layout === "local") {
            flight = take(
              world.edit((d) =>
                maker.interactingFlight(d, Symbol(), law, { mass: q("kg", 2) }),
              ),
            );
          } else {
            const [as, al, ad, bs, bl, bd] = take(
              world.edit((d) =>
                maker.discFlights(
                  d,
                  { scope: Symbol(), law, mass: q("kg", 2) },
                  { scope: Symbol(), law, mass: q("kg", 2) },
                  { radius: q("m", 0.125), restitution: 0.5 },
                ),
              ),
            );
            flight =
              layout === "first"
                ? /** @type {const} */ ([as, al, ad])
                : /** @type {const} */ ([bs, bl, bd]);
          }
          const sources = [
            {
              id: east,
              field: author.velocityField({
                sample: () => ({ ...velocity, xPerSecond: 4 }),
              }),
            },
            {
              id: west,
              field: author.velocityField({
                sample: () => ({ ...velocity, xPerSecond: -4 }),
              }),
            },
          ];
          const installed = take(
            author.wind?.(world, flight, {
              sources,
              response: author.linearDrag(q("kg/s", 1)),
              time: "steady",
            }),
          );
          take(
            world.set(flight[0], {
              kind: "emit",
              grains: [{ number: 0, at: at(0), velocity }],
            }),
          );
          const id = take(world.read(flight[0])).member(0);
          const traces = [];
          take(
            world.trace([], (trace) => {
              if (trace.cause.kind === "interval") traces.push(trace);
            }),
          );
          const report = world.time.elapse(q("host ms", 375));
          take(report);
          const loads = report.transfers.filter((t) => t.kind === "load");
          assert.deepEqual(
            loads.map(
              (t) =>
                /** @type {import("../src/index.js").WindReceipt} */ (t.amount)
                  .force.x.value,
            ),
            [-2, -1.875, -1.7578125],
          );
          assert.deepEqual(
            loads.map((t) => t.interval.start.value),
            [0, 1, 2],
          );
          assert.ok(
            loads.every(
              (t) =>
                t.member === id &&
                /** @type {import("../src/index.js").WindReceipt} */ (t.amount)
                  .grain === id,
            ),
          );
          assert.ok(
            loads.every((t) => {
              const receipt =
                /** @type {import("../src/index.js").WindReceipt} */ (t.amount);
              return (
                receipt.wind.sources.includes(east) &&
                receipt.wind.sources.includes(west)
              );
            }),
          );
          assert.deepEqual(
            traces.flatMap((t) =>
              t.transfers.filter((v) => v.kind === "load").map((v) => v.id),
            ),
            loads.map((v) => v.id),
          );
          assert.equal(
            take(world.read(flight[0])).velocity(id).xPerSecond,
            1.64794921875,
          );
          take(installed.set(undefined));
          take(world.dispose());

          // A law, flight and wind from separate installations still share
          // the original acceleration terms before rounding the result.
          const preciseWorld = host.createTimedWorld(
            Symbol(),
            q("simulation ms", 500),
          );
          const preciseLaw = author.ballistic({
            frame: "world",
            x: q("m/s²", -(2 ** 54)),
            y: zero,
          });
          /** @type {WindFlight} */
          let preciseFlight;
          if (layout === "local") {
            preciseFlight = take(
              preciseWorld.edit((d) =>
                maker.interactingFlight(d, Symbol(), preciseLaw, {
                  mass: q("kg", 1),
                }),
              ),
            );
          } else {
            const [as, al, ad, bs, bl, bd] = take(
              preciseWorld.edit((d) =>
                maker.discFlights(
                  d,
                  { scope: Symbol(), law: preciseLaw, mass: q("kg", 1) },
                  { scope: Symbol(), law: preciseLaw, mass: q("kg", 1) },
                  { radius: q("m", 0.125), restitution: 1 },
                ),
              ),
            );
            preciseFlight = layout === "first" ? [as, al, ad] : [bs, bl, bd];
          }
          take(
            author.wind?.(preciseWorld, preciseFlight, {
              sources: [
                {
                  id: east,
                  field: author.velocityField({
                    sample: () => ({ ...velocity, xPerSecond: 1 }),
                  }),
                },
              ],
              response: author.linearDrag(q("kg/s", 1)),
              time: "steady",
            }),
          );
          take(
            preciseWorld.set(preciseFlight[0], {
              kind: "emit",
              grains: [
                {
                  number: 0,
                  at: at(0),
                  velocity: { ...velocity, xPerSecond: 0 },
                },
              ],
            }),
          );
          const preciseId = take(preciseWorld.read(preciseFlight[0])).member(0);
          assert.ok(preciseId);
          take(
            preciseWorld.edit((d) =>
              d.submit(
                preciseFlight[2],
                "drive",
                {
                  id: preciseId,
                  value: { frame: "world", x: q("m/s²", 2 ** 54), y: zero },
                },
                author.captureGrainAcceleration,
              ),
            ),
          );
          take(preciseWorld.time.advance(1));
          const preciseFrame = take(preciseWorld.read(preciseFlight[0]));
          assert.equal(preciseFrame.get(preciseId).x, 0.125);
          assert.equal(preciseFrame.velocity(preciseId).xPerSecond, 0.5);
          take(preciseWorld.dispose());
        }
      }
    }
  }
}
