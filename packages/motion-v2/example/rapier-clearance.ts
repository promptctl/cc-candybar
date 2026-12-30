import { loadRapier, type Pose } from "@promptctl/candymotion/rapier";
import { approach, approachSource } from "./rapier-approach.js";
import { ms } from "./drive.js";
import { aperture, permitsPassage } from "./glasswing-shutters.js";
import { result } from "./result.js";

const fork = await loadRapier();
function same(a: unknown, b: unknown) {
  if (JSON.stringify(a) !== JSON.stringify(b))
    throw Error(`expected ${JSON.stringify(b)}, got ${JSON.stringify(a)}`);
}
function near(a: number, b: number) {
  if (Math.abs(a - b) > 1e-8) throw Error(`expected ${b}, got ${a}`);
}
function physical(pose: Pose<symbol>) {
  const { x, y, vx, vy, angle, spin, sleeping } = pose;
  return [x, y, vx, vy, angle, spin, sleeping];
}

function run(
  unrelated: number,
  veto: boolean,
  movesPeer: boolean,
  retainContact = false,
) {
  const t = approach(fork, { unrelated, holdFinal: veto, retainContact });
  const { world, active, state, order } = t;
  const initial = t.read();
  const read = t.read;
  const wake = () => world.time.wake;
  same(
    [
      initial.area,
      initial.otherArea,
      initial.driveEvaluations,
      initial.nativeSteps,
    ],
    [1, 1, 0, 0],
  );
  if (wake() !== undefined) throw Error("the parked world requires work");
  const quiet = t.advance(360_000);
  result(quiet);
  same(
    [
      quiet.transfers.length,
      read().activeQueries,
      read().meterReads,
      read().driveEvaluations,
      read().nativeSteps,
    ],
    [0, initial.activeQueries, initial.meterReads, 0, 0],
  );
  const paint = read(),
    anotherPaint = read();
  if (paint.revision !== anotherPaint.revision || wake())
    throw Error("reading a layout requested motion");

  result(t.openLeft());
  const first = t.advance();
  result(first);
  const one = read();
  same(
    [
      one.area,
      one.activeQueries,
      one.meterReads,
      one.otherQueries,
      one.otherReads,
      one.driveEvaluations,
      one.nativeSteps,
      first.transfers.length,
    ],
    [
      0.5,
      initial.activeQueries + 1,
      initial.meterReads + 1,
      initial.otherQueries,
      initial.otherReads,
      0,
      0,
      0,
    ],
  );
  result(t.openOther());
  result(t.advance());
  const other = read();
  same(
    [
      other.area,
      other.otherArea,
      other.activeQueries,
      other.meterReads,
      other.otherQueries,
      other.otherReads,
      other.driveEvaluations,
      other.nativeSteps,
    ],
    [
      0.5,
      0,
      one.activeQueries,
      one.meterReads,
      one.otherQueries + 1,
      one.otherReads + 1,
      0,
      0,
    ],
  );
  if (movesPeer) {
    result(t.kickPeer());
    result(t.advance());
    const moving = read();
    same(
      [
        moving.activeQueries,
        moving.driveEvaluations,
        moving.nativeSteps,
        moving.wing.x,
        moving.wing.vx,
        moving.peer.vx,
      ],
      [one.activeQueries, 0, 1, 0, 0, 1],
    );
    result(t.kickPeer());
  }
  result(world.time.elapse(ms(5)));
  const previous = read();
  const stock = result(world.read(active));
  const frame = result(world.read(state));
  const orderBefore = result(world.read(order));
  const clock = [
    world.time.tick,
    wake(),
    world.time.remainder,
    world.time.backlog,
  ];

  if (veto) {
    const refused = t.openRight();
    if (
      refused.accepted ||
      refused.cause !== "incompatible endpoint" ||
      result(world.read(active)) !== stock ||
      result(world.read(state)) !== frame ||
      result(world.read(order)) !== orderBefore
    )
      throw Error("a refused clearance escaped the authored edit");
    const after = read();
    same(
      [
        after.revision,
        after.area,
        after.driveEvaluations,
        after.nativeSteps,
        after.deliveries,
        after.activeQueries,
        after.meterReads,
      ],
      [
        previous.revision,
        0.5,
        0,
        previous.nativeSteps,
        0,
        previous.activeQueries + 1,
        previous.meterReads,
      ],
    );
    same(
      [world.time.tick, wake(), world.time.remainder, world.time.backlog],
      clock,
    );
    result(t.retryRight());
  } else result(t.openRight());

  if (
    result(world.read(state)) !== frame ||
    world.time.tick.value !== previous.tick ||
    wake()?.tick.value !== previous.tick + 1
  )
    throw Error("permission did not request the next eligible solve");
  same(read().driveEvaluations, 0);
  const opened = result(world.read(active)).coverage;
  same(
    [
      opened.touching.length,
      permitsPassage(opened, "allow"),
      permitsPassage(opened, "hold"),
    ],
    [retainContact ? 1 : 0, true, !retainContact],
  );
  const next = t.advance();
  result(next);
  const final = read();
  const pushed = next.transfers.filter(
    ({ source }) => source === approachSource,
  );
  same(
    [
      pushed.length,
      final.deliveries,
      final.driveEvaluations,
      final.nativeSteps - previous.nativeSteps,
      final.area,
      final.tick - previous.tick,
    ],
    [1, 1, 1, 1, 0, 1],
  );
  if (next.transfers.length !== (movesPeer ? 2 : 1))
    throw Error("the waiting gate duplicated or lost another pending load");
  same(stock.coverage.blockedArea(), 0.5);
  near(final.wing.x, 0.000125);
  near(final.wing.vx, 0.02);
  same([world.time.remainder.decimal, result(world.read(order))], ["5", true]);
  result(t.advance());
  const following = read();
  same([following.deliveries, following.driveEvaluations], [1, 1]);
  result(t.dispose());
  return [
    physical(final.wing),
    physical(final.peer),
    physical(following.wing),
    physical(following.peer),
  ];
}

for (const unrelated of [0, 32, 64]) {
  for (const movesPeer of [false, true])
    same(run(unrelated, true, movesPeer), run(unrelated, false, movesPeer));
}
same(run(0, true, true, true), run(0, false, true, true));

const trial = approach(fork);
const { world, active } = trial;
const retained = result(world.read(active));
const before = trial.read();
const frame = retained.shutters[0]!.region.representation;
const [repackedLeft, repackedRight] = aperture(frame, "ends", {
  reverse: true,
}).obstacles;
if (
  !repackedLeft ||
  !repackedRight ||
  repackedLeft.region === retained.shutters[0]!.region
)
  throw Error("expected separately placed shutter rows");
result(world.set(active, [repackedRight, repackedLeft]));
if (result(world.read(active)) !== retained || world.time.wake)
  throw Error("an equivalent shutter repacking requested work");
result(trial.advance(360_000));
const repacked = trial.read();
same(
  [
    repacked.activeQueries,
    repacked.meterReads,
    repacked.driveEvaluations,
    repacked.nativeSteps,
  ],
  [before.activeQueries, before.meterReads, 0, 0],
);

const duplicate = world.set(active, [repackedLeft, repackedLeft]);
if (duplicate.accepted || result(world.read(active)) !== retained)
  throw Error("a repeated name appeared to be an equivalent selection");

const replacement = Symbol(repackedLeft.id.description);
const authored = { id: replacement, region: repackedLeft.region };
result(world.set(active, [authored, repackedRight]));
authored.id = repackedRight.id;
authored.region = repackedRight.region;
result(trial.advance());
const substituted = result(world.read(active));
if (
  substituted.shutters[0]?.id !== replacement ||
  substituted.shutters[0].region !== repackedLeft.region ||
  !substituted.coverage.overlapping.includes(replacement) ||
  substituted.coverage.overlapping.includes(repackedLeft.id)
)
  throw Error("an accepted obstruction aliases the caller's layout");
same(
  [trial.read().area, trial.read().driveEvaluations, trial.read().nativeSteps],
  [1, 0, 0],
);
result(trial.dispose());
