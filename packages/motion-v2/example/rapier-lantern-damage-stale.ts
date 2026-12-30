import {
  bonded,
  current,
  damageHistory,
  damageTap,
  proposeDamage,
  regionId,
  whole,
  type DamageHistory,
  type DamageLaw,
} from "@promptctl/candymotion";
import { actuation, captureLoad } from "@promptctl/candymotion/rapier";
import { force, setup } from "./rapier-load.js";
import { result } from "./result.js";

const a = regionId();
const b = regionId();
const [bond] = bonded([a, b], [{ key: Symbol("witness"), a, b }]).bonds;
const initial = damageHistory(bond!.id);
const tap = damageTap(initial.bond, { unit: "N", value: 6 });
const law: DamageLaw = (prior, load) => {
  const damage = prior + load.value / 10;
  return { damage, opens: damage > 1 };
};

function checkReceipt(early: boolean) {
  const { w, state, port, read, id } = setup();
  result(w.time.advance(300));
  if (!read().get(id)?.sleeping)
    throw Error("the native witness failed to settle");
  const end = w.time.tick.value + 1;
  const centre = { frame: { local: id }, x: 0, y: 0 };
  const issued = actuation(force(id, centre, tap.load.value));
  const proposed = proposeDamage(initial, tap, law)!;
  function attach() {
    return result(
      w.edit((draft) => {
        const history = draft.install(
          { id: Symbol("receipt-scoped wear"), initial },
          { exact: (value) => value },
        );
        const receipt = draft.install({
          id: Symbol("observed receipt"),
          initial: false,
        });
        draft.evolve(
          [whole(history, Object.is), whole(receipt, Object.is)],
          {
            initial,
            capture: (value: DamageHistory) => value,
            continuation: "exact",
            evolve(previous, applied: boolean, interval) {
              const next =
                applied && interval.end.value === end ? proposed : previous;
              return { next, output: [next, applied], needs: [] };
            },
          },
          ["issued tap"],
          { "issued tap": current(state, (frame) => frame.applied(issued)) },
          (applied: boolean) => applied,
        );
        return [history, receipt] as const;
      }),
    );
  }

  const earlyHistory = early ? attach() : undefined;
  result(
    w.edit((draft) => {
      draft.submit(port, "Nominated tap", issued, captureLoad);
      draft.submit(
        port,
        "Independent balance",
        force(id, centre, -6),
        captureLoad,
      );
    }),
  );
  const delivered = w.time.advance(1);
  result(delivered);
  if (
    delivered.tick.value !== end ||
    delivered.transfers.length !== 2 ||
    !read().get(id)?.sleeping ||
    !read().applied(issued)
  )
    throw Error("the balanced tap did not reach the real sleeping body");

  const [history, receipt] = earlyHistory ?? attach();
  if (!early) {
    const quiet = w.time.advance(1);
    result(quiet);
    if (quiet.transfers.length !== 0 || !read().applied(issued))
      throw Error("the stale receipt control lost its retained frame");
  }
  if (
    !result(w.read(receipt)) ||
    result(w.read(history)).damage !== (early ? 0.6 : 0)
  )
    throw Error(
      "the history did not require this interval’s exact applied tap",
    );
  if (early) {
    const retained = result(w.read(history));
    result(
      w.edit((draft) => {
        draft.submit(
          port,
          "Later independent force",
          force(id, centre, 1),
          captureLoad,
        );
        draft.submit(port, "Later balance", force(id, centre, -1), captureLoad);
      }),
    );
    const later = w.time.advance(1);
    result(later);
    if (
      later.transfers.length !== 2 ||
      result(w.read(receipt)) ||
      result(w.read(history)) !== retained
    )
      throw Error("a later independent delivery erased accepted wear");
  }
  const unavailable = w.checkpoint({
    version: "native tap",
    guarantee: "exact",
  });
  if (
    unavailable.accepted ||
    unavailable.cause !== "continuation unavailable" ||
    unavailable.reason !== "evolution has no exact continuation" ||
    unavailable.target !== port
  )
    throw Error("native continuation did not identify its owning evolution");
  result(w.dispose());
}
checkReceipt(true);
checkReceipt(false);
