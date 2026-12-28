import {
  accepted,
  claim,
  createTimedWorld,
  restore,
  captureSurfacePoint,
  type Evolution,
} from "@promptctl/candymotion";
import { left, right, split, source, back, type Source } from "./partition.js";
import { support } from "./anchor.js";
import { result } from "./result.js";
import { step } from "./drive.js";

type Ring = { kg: number; inertia: number; omega: number };
type Half = { kg: number; x: number; py: number; spin: number };
type Impact = { anchor: Source; ring: Ring; impulse: number; at: number };
const copy = (part: Half) => ({ ...part });
const motion: Evolution<number, number, readonly [number]> = {
  continuation: "exact",
  initial: 0,
  evolve(y, v, interval) {
    const next = y + (v * interval.step.value) / 1000;
    return { next, output: [next], needs: [] };
  },
};
const start = { kg: 12, inertia: 40, omega: 6 };
const seam = source(2, 0.5),
  pin = source(3.5, 2);
for (const reverse of [false, true])
  for (const scenario of ["seam", "pin", "relocated"]) {
    const original = scenario === "seam" ? seam : pin;
    const scope = Symbol();
    const w = createTimedWorld(scope, step);
    const ring = result(
      w.install({ id: Symbol(), initial: start }, (v) => ({ ...v })),
    );
    const seat = result(w.slot({ id: Symbol(), initial: 1 }));
    const anchor = result(
      w.install({ id: Symbol(), initial: original }, (p) =>
        captureSurfacePoint(p),
      ),
    );
    const old = result(
      w.connect(["body", "point", claim("mount")], {
        body: ring,
        point: anchor,
        mount: seat,
      }),
    );
    const choice = result(w.install({ id: Symbol(), initial: "absent" }));
    const history: number[] = [];
    const damage: Evolution<
      number,
      readonly [Ring, string, Source],
      (Impact & { choice: string }) | undefined
    > = {
      initial: 0,
      evolve(prior, [ring, choice, anchor]) {
        history.push(prior);
        const next = prior + 0.5;
        return {
          next,
          output:
            next >= 1
              ? { ring, choice, anchor, impulse: 24, at: 2 }
              : undefined,
          occurrences: next >= 1 ? ["split"] : [],
          needs: [{ kind: "advance", cause: "under load" }],
        };
      },
    };
    const [solver] = result(
      w.edit(
        (d) =>
          [
            d.transform(
              damage,
              ["sheet", "policy", "anchor"],
              {
                sheet: accepted(
                  ring,
                  (r) => r,
                  (a, b) =>
                    a.kg === b.kg &&
                    a.inertia === b.inertia &&
                    a.omega === b.omega,
                ),
                policy: accepted(choice),
                anchor: accepted(
                  anchor,
                  (v) => v,
                  (a, b) =>
                    a.face.id === b.face.id &&
                    a.face.representation === b.face.representation &&
                    a.local.frame === b.local.frame &&
                    a.local.x === b.local.x &&
                    a.local.y === b.local.y,
                ),
              },
              (sheet, policy, anchor) => [sheet, policy, anchor] as const,
              (decision, edit, self) => {
                if (!decision) return undefined;
                const mode = decision.choice;
                const location = decision.anchor;
                const regions = reverse
                  ? ([right.id, left.id] as const)
                  : ([left.id, right.id] as const);
                const parts = edit.split(
                  ring,
                  "impact",
                  regions,
                  (id): Half => {
                    const kg = decision.ring.kg / 2;
                    if (id === left.id)
                      return { kg, x: 5 / 6, py: -30, spin: 71 };
                    if (mode === "missing") throw Error("missing right");
                    return {
                      kg,
                      x: 19 / 6,
                      py: decision.impulse + 30,
                      spin: mode === "spin" ? 0 : 71,
                    };
                  },
                  (shares) => {
                    let mass = 0,
                      p = 0,
                      angular = 0;
                    for (const value of shares.values()) {
                      mass += value.kg;
                      p += value.py;
                      angular += value.x * value.py + value.spin;
                    }
                    return (
                      mass === decision.ring.kg &&
                      p === decision.impulse &&
                      angular ===
                        decision.ring.inertia * decision.ring.omega +
                          decision.at * decision.impulse
                    );
                  },
                  { exact: copy },
                );
                const mapped = support(
                  location,
                  split,
                  mode === "choose" ? right : undefined,
                );
                if (!mapped.split) throw Error("unresolved anchor");
                const a = parts.get(left.id),
                  b = parts.get(right.id),
                  selected = parts.get(mapped.anchor.face.id);
                if (!a || !b || !selected) throw Error("material not bound");
                edit.withdraw(old);
                edit.withdraw(anchor);
                edit.withdraw(self);
                const fresh = edit.install(
                  { id: Symbol(), initial: mapped.anchor },
                  { exact: (p) => captureSurfacePoint(p) },
                );
                const replacement = edit.connect(
                  ["body", "point", claim("mount")],
                  { body: selected, point: fresh, mount: seat },
                );
                const height = edit.install({ id: Symbol(), initial: 0 });
                const fall = edit.evolve(
                  [height],
                  motion,
                  [0],
                  [accepted(b, (v) => v.py / v.kg)],
                  (v) => v,
                );
                return [a, b, fresh, replacement, height, fall] as const;
              },
              (v) =>
                v && {
                  ...v,
                  ring: { ...v.ring },
                  anchor: captureSurfacePoint(v.anchor),
                },
            ),
          ] as const,
      ),
    );
    result(w.time.advance(1));
    const cases =
      original === seam
        ? ["absent", "missing", "spin", "ambiguous"]
        : ["absent", "missing", "spin"];
    for (const mode of cases) {
      const held = mode === "absent" ? { ...original, face: back } : original;
      result(
        w.edit((d) => {
          d.set(anchor, held);
          d.set(choice, mode);
        }),
      );
      const revision = w.revision;
      const refused = w.time.advance(1);
      if (
        refused.accepted ||
        refused.completed ||
        refused.bindings(solver).length ||
        refused.occurrences.length ||
        refused.transfers.length ||
        w.revision !== revision ||
        w.time.tick.value !== 1 ||
        result(w.claimAt(seat))?.owner !== old ||
        result(w.read(ring)).kg !== 12 ||
        result(w.read(anchor)).face.id !== held.face.id ||
        result(w.read(anchor)).local.x !== original.local.x
      )
        throw Error("partial " + mode);
    }
    result(w.set(choice, original === seam ? "choose" : "unique"));
    const moved = scenario === "relocated";
    if (moved) result(w.set(anchor, source(0.5, 2)));
    const done = w.time.advance(1);
    result(done);
    const change = done.bindings(solver)[0],
      record = done.transfers[0],
      event = done.occurrences[0];
    if (
      !change ||
      change.revision !== done.revision ||
      done.tick.value !== 2 ||
      done.transfers.length !== 1 ||
      record?.kind !== "split" ||
      record.from !== ring ||
      record.solver !== solver ||
      record.revision !== done.revision ||
      record.interval.end.value !== 2 ||
      event?.payload !== "split" ||
      event.revision !== done.revision ||
      event.origin !== solver ||
      done.occurrences.length !== 1
    )
      throw Error("incoherent fracture");
    const [a, b, point, replaced, height, fall] = change.result;
    const next = result(w.claimAt(seat)),
      mapped = result(w.read(point));
    if (
      w.read(ring).accepted ||
      w.read(anchor).accepted ||
      !next ||
      next.owner !== replaced ||
      !next.endpoints.some(
        (v) => v.role === "body" && v.endpoint === (moved ? a : b),
      ) ||
      mapped.face.id !== (moved ? left : right).id ||
      mapped.local.x !== (moved ? 0.5 : original.local.x - 2) ||
      mapped.local.y !== original.local.y
    )
      throw Error("lost attachment");
    const A = result(w.read(a)),
      B = result(w.read(b));
    if (
      record.amount.length !== 2 ||
      !record.amount.some(
        (part) => part.binding === a && part.region === left.id,
      ) ||
      !record.amount.some(
        (part) => part.binding === b && part.region === right.id,
      )
    )
      throw Error("lost lineage");
    if (
      A.kg !== 6 ||
      B.kg !== 6 ||
      A.py !== -30 ||
      B.py !== 54 ||
      A.spin !== 71 ||
      B.spin !== 71 ||
      A.x * A.py + B.x * B.py + A.spin + B.spin !== 288 ||
      result(w.read(height)) !== 0
    )
      throw Error("lost momentum");
    result(w.time.advance(1));
    if (result(w.read(height)) !== 0.09) throw Error("late separation");
    const quiet = w.revision;
    result(w.time.advance(20));
    if (
      w.revision !== quiet ||
      history.join() !== [0, ...cases.map(() => 0.5), 0.5].join()
    )
      throw Error("lost rest or history");
    const saved = result(
      w.checkpoint({ guarantee: "exact", version: "halves" }),
    );
    result(w.dispose());
    const {
      world,
      bindings: [l, r, mount, claimant, spot, y],
    } = result(
      restore(saved, scope, "halves", (d, pair) => {
        const half: Half = { kg: 0, x: 0, py: 0, spin: 0 };
        const r = pair(
          b,
          d.install({ id: right.id, initial: half }, { exact: copy }),
        );
        const l = pair(
          a,
          d.install({ id: left.id, initial: half }, { exact: copy }),
        );
        pair(choice, d.install({ id: Symbol(), initial: "" }));
        const spot = pair(
          point,
          d.install(
            {
              id: Symbol(),
              get initial(): typeof mapped {
                throw Error("unexpected assembly read");
              },
            },
            { exact: (p) => captureSurfacePoint(p) },
          ),
        );
        const mount = pair(seat, d.slot({ id: Symbol(), initial: 0 }));
        const claimant = pair(
          replaced,
          d.connect(["body", "point", claim("mount")], {
            body: pair.endpoint(replaced, "body") === a ? l : r,
            point: spot,
            mount,
          }),
        );
        const y = pair(height, d.install({ id: Symbol(), initial: 0 }));
        pair(
          fall,
          d.evolve(
            [y],
            motion,
            [0],
            [accepted(r, (v) => v.py / v.kg)],
            (n) => n,
          ),
        );
        return [l, r, mount, claimant, spot, y] as const;
      }),
    );
    const held = result(world.claimAt(mount));
    if (
      held?.owner !== claimant ||
      !held.endpoints.some(
        (e) => e.role === "body" && e.endpoint === (moved ? l : r),
      ) ||
      result(world.read(spot)).face.id !== mapped.face.id ||
      result(world.read(y)) !== 0.09 ||
      world.time.wake ||
      world.read(ring).accepted
    )
      throw Error("unbound restored half");
    result(world.set(r, { ...B, py: 6 }));
    result(world.time.advance(1));
    if (
      result(world.read(y)) !== 0.09 + 0.01 ||
      result(world.read(l)).py !== -30
    )
      throw Error("lost child history");
    result(world.dispose());
  }
