import {
  bonded,
  createTimedWorld,
  damageHistory,
  damageTap,
  proposeDamage,
  regionId,
  restore,
  whole,
  type DamageHistory,
  type DamageLaw,
  type DamageTap,
  type Receiving,
  type TimedEdit,
} from "@promptctl/candymotion";
import { ms, step } from "./drive.js";
import { result } from "./result.js";

const a = regionId();
const b = regionId();
const c = regionId();
const join = Symbol("seam");
const stock = bonded(
  [a, b, c],
  [
    { key: join, a, b },
    { key: Symbol("independent joint"), a, b: c },
  ],
);
const seam = stock.bonds[0]!;
const other = damageHistory(stock.bonds[1]!.id);
const first = damageTap(seam.id, { unit: "N", value: 6 });
const second = damageTap(seam.id, { unit: "N", value: 6 });
const threshold = damageTap(seam.id, { unit: "N", value: 4 });
const scope = Symbol("adhesive history");
const key = Symbol("selected wear");
const peerKey = Symbol("unrelated wear");
const version = "paper bond history";
const law: DamageLaw = (current, load) => {
  const damage = current + load.value / 10;
  return { damage, opens: damage > 1 };
};
let nominations = 0;
const borrowed: DamageTap = {
  ...first,
  get id() {
    return nominations++ === 0 ? first.id : second.id;
  },
};
const nominated = proposeDamage(damageHistory(seam.id), borrowed, law)!;
if (
  nominations !== 1 ||
  proposeDamage(nominated, first, law) ||
  proposeDamage(nominated, second, law)?.damage !== 1.2
)
  throw Error("the wear law spent a different identity than it selected");

let measurements = 0;
const sampled = proposeDamage(
  damageHistory(seam.id),
  {
    ...first,
    load: {
      unit: "N",
      get value() {
        return ++measurements === 1 ? 6 : 12;
      },
    },
  },
  (current, load) => {
    const value = load.value;
    if (value !== load.value)
      throw Error("the selected force expired during the law");
    return law(current, load);
  },
);
if (measurements !== 1 || sampled?.damage !== 0.6)
  throw Error("damage did not retain the selected force before evaluation");

const keep = (value: DamageHistory) => value;
const retained = { exact: keep };
const copy = (tap: DamageTap): DamageTap =>
  Object.freeze({
    ...tap,
    load: Object.freeze({ ...tap.load }),
  });

function paper<W extends symbol>(d: Pick<TimedEdit<W>, "install" | "receive">) {
  const initial = damageHistory(seam.id);
  const current = d.install({ id: key, initial }, retained);
  const idle = d.install({ id: peerKey, initial: other }, retained);
  const receiver = d.receive(
    [whole(current, Object.is)],
    {
      receive: (batch: readonly DamageTap[]) => batch,
      continuation: { exact: copy },
      submissionKey: (tap) => tap.id,
      validateSubmission(tap) {
        if (tap.bond !== seam.id)
          throw RangeError("tap belongs to another material");
        return undefined;
      },
    },
    {
      initial,
      capture: keep,
      continuation: "exact",
      evolve(before: DamageHistory, batch: readonly DamageTap[] = []) {
        let next = before;
        for (const tap of batch) next = proposeDamage(next, tap, law) ?? next;
        return {
          next,
          output: [next] as const,
          occurrences: !before.opened && next.opened ? ["opened" as const] : [],
          needs: [],
        };
      },
    },
  );
  return [current, receiver, idle] as const;
}

function apply<W extends symbol>(
  world: ReturnType<typeof createTimedWorld<W>>,
  receiver: Receiving<W, DamageTap>,
  tap: DamageTap,
) {
  result(
    world.edit((d) => {
      d.submit(receiver, "Nominated paper tap", tap, copy);
    }),
  );
  const advanced = world.time.elapse(ms(10));
  result(advanced);
  return advanced.occurrences;
}

const origin = createTimedWorld(scope, step);
const [history, input, peer] = result(origin.edit(paper));
if (
  apply(origin, input, first).length !== 0 ||
  result(origin.read(history)).damage !== 0.6
)
  throw Error("the first paper reading did not retain partial wear");
const save = result(origin.checkpoint({ guarantee: "exact", version }));
function branch() {
  return result(
    restore(save, scope, version, (draft, pair) => {
      const [fresh, receiver, idle] = paper(draft);
      return [
        pair(history, fresh),
        pair(input, receiver),
        pair(peer, idle),
      ] as const;
    }),
  );
}
const same = branch();
const edge = branch();
const replay = branch();
const [sameHistory, sameInput, samePeer] = same.bindings;
if (
  sameHistory === history ||
  same.world.read(history).accepted ||
  result(same.world.read(sameHistory)).damage !== 0.6 ||
  same.world.time.wake
)
  throw Error("fresh provider did not resume the partial history quietly");
const control = apply(origin, input, second);
const resumed = apply(same.world, sameInput, second);
if (
  resumed.length !== 1 ||
  resumed[0]?.payload !== "opened" ||
  resumed[0]?.tick.value !== control[0]?.tick.value ||
  result(same.world.read(sameHistory)).damage !== 1.2 ||
  !result(same.world.read(sameHistory)).opened ||
  result(same.world.read(samePeer)) !== other
)
  throw Error("resumed paper tap opened at a different history");
const [edgeHistory, edgeInput] = edge.bindings;
if (
  apply(edge.world, edgeInput, threshold).length !== 0 ||
  result(edge.world.read(edgeHistory)).opened ||
  result(edge.world.read(edgeHistory)).damage !== 1
)
  throw Error("exact threshold opened the paper bond");
const [replayHistory, replayInput] = replay.bindings;
const oldReading = result(replay.world.read(replayHistory));
if (
  apply(replay.world, replayInput, copy(first)).length !== 0 ||
  result(replay.world.read(replayHistory)) !== oldReading
)
  throw Error("restored provider spent an old tap");
const unrelated = replay.world.edit((d) => {
  d.submit(replayInput, "Foreign tap", damageTap(other.bond, first.load), copy);
});
if (unrelated.accepted || replay.world.time.wake)
  throw Error("the unrelated joint entered the selected history");
const replacement = bonded([a, b], [{ key: join, a, b }]).bonds[0]!;
const fresh = damageHistory(replacement.id);
if (
  fresh.bond === oldReading.bond ||
  fresh.damage !== 0 ||
  oldReading.damage !== 0.6 ||
  proposeDamage(fresh, damageTap(replacement.id, first.load), law)?.damage !==
    0.6
)
  throw Error("the reused label inherited another bond’s history");
let selectedBond = seam.id;
const borrowedHistory: DamageHistory = {
  ...damageHistory(seam.id),
  get bond() {
    return selectedBond;
  },
};
const afterBorrow = proposeDamage(borrowedHistory, first, (score, load) => {
  selectedBond = replacement.id;
  return law(score, load);
});
if (afterBorrow?.bond !== seam.id || afterBorrow.damage !== 0.6)
  throw Error("the wear law changed the selected bond during evaluation");

let selectedDamage = oldReading.damage;
const borrowedDamage: DamageHistory = {
  ...oldReading,
  get damage() {
    return selectedDamage;
  },
};
let decreasingDamage = false;
try {
  proposeDamage(borrowedDamage, second, (score) => {
    selectedDamage = 0;
    return { damage: score - 0.1, opens: false };
  });
} catch (error) {
  if (!(error instanceof RangeError)) throw error;
  decreasingDamage = true;
}
if (!decreasingDamage || oldReading.damage !== 0.6)
  throw Error("the wear law decreased the selected prior score");

for (const world of [origin, same.world, edge.world, replay.world])
  result(world.dispose());
