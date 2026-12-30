import {
  accepted,
  bonded,
  current,
  damageHistory,
  damageTap,
  proposeDamage,
  regionId,
  whole,
  type DamageHistory,
  type DamageLaw,
  type DamageTap,
} from "@promptctl/candymotion";
import {
  actuation,
  captureLoad,
  type Actuation,
  type AssemblyFrame,
  type Body,
  type BodyForce,
} from "@promptctl/candymotion/rapier";
import { ms, step } from "./drive.js";
import { expect, force, setup } from "./rapier-load.js";
import { result } from "./result.js";

const opened = "stencil opened";
const newtons = (value: number) => ({ unit: "N" as const, value });
const law: DamageLaw = (previous, load) => {
  const damage = previous + load.value / 10;
  return { damage, opens: damage > 1 };
};

interface Attempt {
  readonly tick: number;
  readonly request: Actuation;
  readonly history: DamageHistory;
}

function check(value: unknown, message: string): asserts value {
  if (!value) throw Error(message);
}

function trial() {
  const key = Symbol("stencil seam");
  const peerKey = Symbol("neighbour seam");
  const [a, b, c, d] = [
    regionId(),
    regionId(),
    regionId(),
    regionId(),
  ] as const;
  const graph = bonded(
    [a, b, c, d],
    [
      { key, a, b },
      { key: peerKey, a: c, b: d },
    ],
  );
  const bond = graph.bonds.find((bond) => bond.key === key)!.id;
  const peerBond = graph.bonds.find((bond) => bond.key === peerKey)!.id;

  const body = (x: number, y: number, vx = 0): Body => ({
    id: Symbol("stock"),
    x,
    y,
    sensor: true,
    shape: { kind: "box", halfWidth: 0.5, halfHeight: 0.5 },
    motion: { kind: "dynamic", density: 1, vx },
  });
  const bodies = [
    body(0, 0),
    body(1, 0),
    body(0, 3, 0.125),
    body(1, 3, 0.125),
  ] as const;
  const { w, state, port, read } = setup(bodies, step.value);
  const primary = read().member(bodies[0].id)!;
  const mate = read().member(bodies[1].id)!;
  const peer = read().member(bodies[2].id)!;
  const peerMate = read().member(bodies[3].id)!;
  for (const [joint, from, to] of [
    [key, primary, mate],
    [peerKey, peer, peerMate],
  ] as const) {
    result(
      w.set(state, {
        kind: "fasten",
        key: joint,
        a: { frame: { local: from }, x: 0.5, y: 0 },
        b: { frame: { local: to }, x: -0.5, y: 0 },
        angle: 0,
        contacts: false,
      }),
    );
  }

  const link = read().connection(key)!;
  const otherLink = read().connection(peerKey)!;
  const [history, otherHistory, pending] = result(
    w.edit(
      (draft) =>
        [
          draft.install(
            { id: Symbol("stencil wear"), initial: damageHistory(bond) },
            (value) => value,
          ),
          draft.install(
            { id: Symbol("neighbour wear"), initial: damageHistory(peerBond) },
            (value) => value,
          ),
          draft.install<Attempt | undefined>(
            { id: Symbol("planned tap"), initial: undefined },
            (value) => value,
          ),
        ] as const,
    ),
  );

  result(
    w.edit((draft) => {
      draft.evolve(
        [whole(history, Object.is)],
        {
          initial: undefined,
          continuation: "exact",
          evolve(
            next,
            {
              planned,
              prior,
              solved,
            }: {
              planned: Attempt | undefined;
              prior: DamageHistory;
              solved: AssemblyFrame;
            },
            interval,
          ) {
            if (
              planned?.tick !== interval.end.value ||
              !solved.applied(planned.request)
            )
              return { next, output: [prior], needs: [] };
            const found = solved.connection(key);
            check(
              planned.history.opened ? !found : found?.id === link.id,
              "wear and the actual native seam disagree",
            );
            return {
              next,
              output: [planned.history],
              occurrences: planned.history.opened ? [opened] : [],
              needs: [],
            };
          },
        },
        ["planned", "prior", "solved"],
        {
          planned: accepted(pending, (value) => value, Object.is),
          prior: accepted(history, (value) => value, Object.is),
          solved: current(state, (value) => value, Object.is),
        },
        (planned, prior, solved) => ({ planned, prior, solved }),
      );
    }),
  );

  const wear = () => result(w.read(history));
  const connected = () => read().connection(key)?.id === link.id;
  function sample() {
    const frame = read();
    return [primary, mate, peer, peerMate].map((id) => {
      const { x, y, angle, vx, vy, spin, sleeping } = frame.get(id)!;
      return [x, y, angle, vx, vy, spin, sleeping];
    });
  }

  function send(tap: DamageTap, substitute = false) {
    const tick = w.time.tick.value + 1;
    if (result(w.read(pending))?.tick === tick)
      throw RangeError("one fatigue tap per interval");
    const {
      id,
      bond,
      load: { unit, value },
    } = tap;
    const captured = Object.freeze({ unit, value });
    const after = proposeDamage(wear(), { id, bond, load: captured }, law);
    if (!after) return;
    const load: BodyForce = {
      target: { id: primary, accepts: "N" },
      at: { frame: { local: primary }, x: 0, y: 0 },
      x: captured,
      y: newtons(0),
    };
    const request = actuation(load, after.opened ? link : undefined);
    const physical = substitute ? actuation(load) : request;
    const planned = Object.freeze({
      tick,
      request,
      history: after,
    });
    result(
      w.edit((draft) => {
        draft.set(pending, planned);
        draft.submit(port, "fatigue tap", physical, captureLoad);
      }),
    );
    return { request, physical };
  }

  function control() {
    check(
      read().connection(peerKey)?.id === otherLink.id,
      "unrelated seam lost its live link",
    );
    check(
      result(w.read(otherHistory)).damage === 0,
      "unrelated bond accumulated selected wear",
    );
    expect(read().get(peer)!.vx, 0.125);
    expect(read().get(peerMate)!.vx, 0.125);
  }

  function replaceSeam() {
    const frame = read();
    result(
      w.set(state, {
        kind: "fasten",
        key,
        a: { ...link.a, x: frame.get(mate)!.x - frame.get(primary)!.x - 0.5 },
        b: link.b,
        angle: 0,
        contacts: false,
      }),
    );
    const replacement = read().connection(key);
    check(
      replacement && replacement.id !== link.id,
      "a replacement kept the departed seam identity",
    );
    const obsolete = actuation(
      force(primary, { frame: { local: primary }, x: 0, y: 0 }, 6),
      link,
    );
    const refused = w.edit((draft) =>
      draft.submit(port, "departed seam", obsolete, captureLoad),
    );
    const freshBond = bonded([a, b], [{ key, a, b }]).bonds[0]!.id;
    check(
      !refused.accepted &&
        read().connection(key) === replacement &&
        freshBond !== bond &&
        damageHistory(freshBond).damage === 0 &&
        wear().opened,
      "the old seam acquired authority or damage crossed to the replacement",
    );
  }

  const veto = () => {
    let proposed: DamageHistory | undefined;
    const requirement = [
      {
        role: "require intact seam",
        accepts: (value: DamageHistory) => {
          proposed = value;
          return !value.opened;
        },
      },
    ] as const;
    const claim = result(
      w.connect(requirement, { "require intact seam": history }),
    );
    return {
      observed: () => proposed,
      withdraw: () => result(w.withdraw(claim)),
    };
  };

  return {
    w,
    read,
    bond,
    primary,
    mate,
    wear,
    connected,
    sample,
    send,
    control,
    replaceSeam,
    veto,
  };
}

function firstTap(run: ReturnType<typeof trial>) {
  const { w, bond, send, wear, connected, read, primary, mate } = run;
  const tap = damageTap(bond, newtons(6));
  let loadReads = 0;
  const borrowed = {
    ...tap,
    get load() {
      return ++loadReads === 1 ? tap.load : newtons(0);
    },
  };
  const issued = send(borrowed)!;
  check(
    loadReads === 1 && issued.request.force.x.value === 6,
    "wear and force did not use the same nominated load",
  );
  const queued = w.inspect().revision;
  for (const attempt of [tap, damageTap(bond, newtons(6))]) {
    let refused = false;
    try {
      send(attempt);
    } catch (error) {
      refused =
        error instanceof RangeError &&
        error.message === "one fatigue tap per interval";
    }
    check(
      refused && w.inspect().revision === queued,
      "a second tap entered the same interval",
    );
  }
  const first = w.time.elapse(ms(10));
  result(first);
  const receipt = first.transfers[0];
  check(
    first.tick.value === 1 &&
      first.transfers.length === 1 &&
      receipt?.amount === issued.request &&
      receipt.interval.end.value === 1 &&
      !first.occurrences.some((event) => event.payload === opened),
    "first tap lost its interval receipt",
  );
  const partial = wear();
  check(
    partial.damage === 0.6 && connected(),
    "first 6 N tap should leave the seam intact",
  );
  expect(read().get(primary)!.vx, 0.03);
  expect(read().get(mate)!.vx, 0.03);

  const beforeCopy = w.inspect().revision;
  check(
    !send({ ...tap }) && w.inspect().revision === beforeCopy,
    "copied old tap reached the native inbox",
  );
  const skipped = w.time.elapse(ms(10));
  result(skipped);
  check(
    skipped.tick.value === 2 &&
      skipped.transfers.length === 0 &&
      wear() === partial,
    "the copied tap changed accepted wear",
  );
  expect(read().get(primary)!.vx, 0.03);
  return { tap, partial, receipt };
}

function opening(refuse: boolean) {
  const run = trial();
  const { w, bond, send, wear, connected, sample, read, primary, mate } = run;
  const { partial, receipt, tap } = firstTap(run);
  const equalTap = damageTap(bond, newtons(6));
  check(equalTap.id !== tap.id, "equal taps shared an identity");
  const original = read();
  const before = sample();
  const issued = send(equalTap)!;
  const hold = refuse ? run.veto() : undefined;
  let elapsed = 13;
  if (hold) {
    const beforeRevision = w.inspect().revision;
    const rejected = w.time.elapse(ms(elapsed));
    check(
      !rejected.accepted &&
        hold.observed()?.damage === 1.2 &&
        hold.observed()?.opened,
      "the late requirement did not see the prepared opening",
    );
    check(
      rejected.revision === beforeRevision &&
        rejected.tick.value === 2 &&
        rejected.transfers.length === 0 &&
        rejected.occurrences.length === 0 &&
        w.time.backlog === 1 &&
        w.time.remainder.decimal === "3",
      "the refused opening spent time or published evidence",
    );
    check(
      connected() &&
        wear() === partial &&
        read() === original &&
        JSON.stringify(sample()) === JSON.stringify(before),
      "the refusal changed the accepted assembly",
    );
    check(
      receipt.amount !== issued.request && receipt.interval.end.value === 1,
      "the accepted first receipt changed during refusal",
    );
    hold.withdraw();
    elapsed = 0;
  }
  const accepted = w.time.elapse(ms(elapsed));
  result(accepted);
  const transfer = accepted.transfers[0];
  check(
    accepted.tick.value === 3 &&
      accepted.transfers.length === 1 &&
      transfer?.amount === issued.request &&
      transfer.id !== receipt.id &&
      transfer.interval.start.value === 2 &&
      transfer.interval.end.value === 3 &&
      accepted.occurrences.filter((event) => event.payload === opened)
        .length === 1,
    "the opening did not publish one attributable receipt and occurrence",
  );
  check(
    !connected() &&
      wear().damage === 1.2 &&
      wear().opened &&
      partial.damage === 0.6 &&
      w.time.backlog === 0 &&
      w.time.remainder.decimal === "3",
    "the opening did not commit atomically",
  );
  check(!send(equalTap), "a spent opening was offered again");
  expect(read().get(primary)!.vx, 0.06);
  expect(read().get(mate)!.vx, 0.06);
  run.control();
  const firstFree = sample();
  const following = w.time.elapse(ms(7));
  result(following);
  check(
    following.tick.value === 4 &&
      following.transfers.length === 0 &&
      !following.occurrences.some((event) => event.payload === opened),
    "the next free interval replayed the opening",
  );
  const output = [firstFree, sample()];
  run.replaceSeam();
  result(w.dispose());
  return output;
}

check(
  JSON.stringify(opening(true)) === JSON.stringify(opening(false)),
  "late refusal and zero-time retry diverged from the uninterrupted branch",
);

for (const substitute of [false, true]) {
  const run = trial();
  firstTap(run);
  const next = run.send(
    damageTap(run.bond, newtons(substitute ? 6 : 4)),
    substitute,
  )!;
  const accepted = run.w.time.elapse(ms(10));
  result(accepted);
  check(
    accepted.transfers.length === 1 &&
      accepted.transfers[0]?.amount === next.physical &&
      !accepted.occurrences.some((event) => event.payload === opened) &&
      run.connected() &&
      !run.wear().opened,
    "the exact tie or unrelated equal input opened the seam",
  );
  check(
    run.wear().damage === (substitute ? 0.6 : 1),
    "damage was credited to a substitute firing or lost at the exact threshold",
  );
  const frame = run.read();
  check(
    frame.applied(next.physical) && frame.applied(next.request) === !substitute,
    "the applied evidence ceased to identify the firing",
  );
  expect(frame.get(run.primary)!.vx, substitute ? 0.06 : 0.05);
  run.control();
  result(run.w.dispose());
}
