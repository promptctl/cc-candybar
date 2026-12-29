import {
  accepted,
  bonded,
  captureSurfacePoint,
  connectedRegions,
  createTimedWorld,
  cut,
  mapCut,
  regionId,
  sameSurfacePoint,
  type Bonded,
  type BondId,
  type Location,
  type SurfacePoint,
} from "@promptctl/candymotion";
import { at, front, mark, plate, type sheet } from "./plate.js";
import { support } from "./anchor.js";
import { lettering } from "./ink.js";
import { result } from "./result.js";
import { step } from "./drive.js";

const drawing = Symbol("drawing");
type Spot = SurfacePoint<typeof drawing>;
type Remove = readonly [BondId, ...BondId[]];

// The provider knows how to relocate rows and open bonds on the current
// stock. It has no ink or drawing input.
function inventory(start: () => Bonded) {
  const rows: Bonded[] = [];
  let offset = 0;
  function store() {
    let reads = 0;
    function allocate(): Location<Bonded, Remove> {
      const slot = rows.push(start()) - 1 - offset;
      const index = () => slot + offset;
      return {
        read: () => {
          reads++;
          return rows[index()]!;
        },
        prepare(ids) {
          const next = rows[index()]!.without(...ids);
          return {
            read: () => next,
            publish() {
              rows[index()] = next;
            },
          };
        },
        retire() {
          delete rows[index()];
        },
      };
    }
    return {
      allocate,
      get reads() {
        return reads;
      },
    };
  }
  return {
    store,
    move() {
      rows.length++;
      rows.copyWithin(1, 0);
      delete rows[0];
      offset++;
    },
  };
}

const shape = cut(plate, at(2, 0), at(2, 4));
for (const reverse of [false, true])
  for (const shift of [0, 2 ** 56]) {
    const map = mapCut(
      front,
      drawing,
      reverse ? shape.slice().reverse() : shape,
      () => ({ frame: drawing, x: shift, y: shift }),
    );
    const pin = map.survivors(mark(3.5, 2));
    if (pin.kind !== "unique") throw Error("expected an unambiguous mark");
    const right = map.pieceFor(pin.value.face)!;
    const left = map.pieces.find((p) => p !== right)!;
    const a = regionId(),
      b = regionId();
    const lower = Symbol(),
      upper = Symbol();
    const bridges = [
      { key: lower, a, b },
      { key: upper, a, b },
    ];
    const table = inventory(() => bonded([a, b], bridges));
    const row = table.store(),
      neighbor = table.store();
    const w = createTimedWorld(Symbol(), step);
    const [ref, peer, point, tint] = result(
      w.edit(
        (d) =>
          [
            d.admit(row.allocate),
            d.admit(neighbor.allocate),
            d.install({ id: Symbol(), initial: pin.value }, (p) =>
              captureSurfacePoint<typeof drawing>(p),
            ),
            d.install({ id: Symbol(), initial: "red" }),
          ] as const,
      ),
    );
    const read = () => result(w.read(ref));
    const graph = read(),
      other = result(w.read(peer));
    let checks = 0;
    const required = result(
      w.connect(
        [
          "sheet",
          {
            role: "anchor",
            accepts: (p: Spot) => {
              checks++;
              return map.sourceAt(p) !== undefined;
            },
          },
        ] as const,
        { sheet: ref, anchor: point },
      ),
    );
    const topology = accepted(ref, (g) => g, Object.is);
    const counts: string[] = [];
    const survey = result(
      w.watch(
        [topology],
        (graph) =>
          [graph.bonds.length, connectedRegions(graph).length].join("/"),
        (s) => counts.push(s.result),
      ),
    );
    const points: Spot[] = [];
    const anchor = result(
      w.watch(
        [accepted(point, (p) => p, sameSurfacePoint)],
        (p) => p,
        (s) => points.push(s.result),
      ),
    );
    const query = result(
      w.bind(connectedRegions, ["sheet"], { sheet: ref }, (g) => g),
    );
    const ink = (colour: string) =>
      lettering<typeof sheet, typeof drawing, string>(
        map,
        (p) => colour + " " + p.local.x + "," + p.local.y,
        "edge",
      );
    const paint = () => ink(result(w.read(tint)))(result(w.read(point)));
    let events = 0;
    const log = result(
      w.trace([], (r) => {
        events += r.occurrences.length;
      }),
    );
    const upperId = graph.bonds.find((e) => e.key === upper)!.id;
    const lowerId = graph.bonds.find((e) => e.key === lower)!.id;
    function open(at: Spot | undefined) {
      return w.edit((d) => {
        d.set(ref, [lowerId]);
        if (at) d.set(point, at);
        else d.withdraw(point);
        return [] as const;
      });
    }
    result(w.set(ref, [upperId]));
    const unique = read();
    const otherReads = neighbor.reads;
    const again = result(w.admit(row.allocate));
    if (result(w.read(again)).bonds.length !== 2 || read() !== unique)
      throw Error("reused live slot");
    result(w.withdraw(again));
    const revision = w.revision;
    table.move();
    if (
      paint() !== "red 3.5,2" ||
      map.pieceFor(result(w.read(point)).face) !== right ||
      read() !== unique ||
      w.revision !== revision
    )
      throw Error("row became identity");
    const beforeTint = row.reads,
      beforeChecks = checks;
    result(w.set(tint, "cyan"));
    if (
      row.reads !== beforeTint ||
      checks !== beforeChecks ||
      paint() !== "cyan 3.5,2" ||
      counts.join() !== "2/1,1/1" ||
      points.length !== 1 ||
      w.time.wake
    )
      throw Error("paint changed the plate");
    const before = w.revision;
    const choose = (y: number, face?: typeof right.front) => {
      const choice = support(mark(2, y), map, face);
      return choice.split ? choice.anchor : undefined;
    };
    if (
      // @ts-expect-error A historical reading carries no edit authority.
      w.set(ref, graph).accepted ||
      // @ts-expect-error The command needs at least one bond.
      w.set(ref, []).accepted ||
      w.set(ref, [upperId]).accepted ||
      w.set(ref, [lowerId, lowerId]).accepted ||
      w.set(ref, [other.bonds[1]!.id]).accepted
    )
      throw Error("invalid command was published");
    const unprinted = map.survivors(mark(0.5, 2));
    if (unprinted.kind !== "unique") throw Error("expected left face");
    const misplaced = open({ ...unprinted.value, face: right.front });
    if (misplaced.accepted || misplaced.cause !== "incompatible endpoint")
      throw Error("wrong side of material received the pin");
    const veto = open(choose(0.5));
    if (
      veto.accepted ||
      veto.cause !== "required endpoint" ||
      w.revision !== before ||
      read() !== unique ||
      paint() !== "cyan 3.5,2" ||
      w.time.wake ||
      counts.join() !== "2/1,1/1" ||
      events
    )
      throw Error("ambiguous edit leaked");
    const chosen = choose(0.5, right.front)!;
    result(open(chosen));
    const pair = result(w.evaluate(query));
    if (
      pair.length !== 2 ||
      !pair.some((c) => c[0] === a) ||
      !pair.some((c) => c[0] === b) ||
      paint() !== "cyan 2,0.5" ||
      counts.join() !== "2/1,1/1,0/2"
    )
      throw Error("wrong accepted groups");
    const reads = row.reads;
    result(w.set(point, choose(3.5, right.front)!));
    result(w.set(point, choose(3.5, left.front)!));
    if (
      row.reads !== reads ||
      points.map(ink("red")).join() !==
        "red 3.5,2,red 2,0.5,red 2,3.5,red 2,3.5" ||
      map.pieceFor(points.at(-1)!.face) !== left ||
      counts.length !== 3 ||
      neighbor.reads !== otherReads ||
      w.time.wake ||
      w.needsCalculation
    )
      throw Error("endpoint became topology");
    const quiet = w.time.advance(360000);
    result(quiet);
    if (
      quiet.occurrences.length ||
      row.reads !== reads ||
      events ||
      w.time.wake ||
      result(w.read(peer)) !== other ||
      survey.failure ||
      anchor.failure ||
      log.failure
    )
      throw Error("spurious work or failure");
    result(w.withdraw(required));
    result(w.withdraw(query));
    result(w.withdraw(ref));
    const replacement = result(w.admit(row.allocate));
    // @ts-expect-error The single allocation has the same restricted writes.
    if (w.set(replacement, graph).accepted)
      throw Error("restored a historical graph");
    const unavailable = w.checkpoint({ guarantee: "exact", version: "press" });
    if (
      unavailable.accepted ||
      unavailable.cause !== "continuation unavailable" ||
      (unavailable.target !== replacement && unavailable.target !== peer)
    )
      throw Error("stock has no full restore operation");
    const remove = (id: BondId) => w.set(replacement, [id]);
    if (remove(lowerId).accepted) throw Error("revived an old command");
    result(remove(result(w.read(replacement)).bonds[0]!.id));
    result(w.dispose());
    if (
      ink("red")(points[0]!) !== "red 3.5,2" ||
      connectedRegions(unique).length !== 1
    )
      throw Error("lost retained material");
  }
