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
interface Sever {
  readonly kind: "sever";
  readonly bonds: readonly [BondId, ...BondId[]];
  readonly anchor: Spot | undefined;
}
type Edit =
  | Sever
  | { readonly kind: "pin"; readonly anchor: Spot | undefined }
  | { readonly kind: "tint"; readonly colour: string };
interface Panel {
  readonly graph: Bonded;
  readonly tint: string;
  readonly anchor: Spot | undefined;
}

function copy(panel: Panel): Panel {
  return {
    graph: panel.graph,
    tint: panel.tint,
    anchor: panel.anchor && captureSurfacePoint(panel.anchor),
  };
}

function update(current: Panel, change: Edit): Panel {
  switch (change.kind) {
    case "pin":
      return copy({ ...current, anchor: change.anchor });
    case "tint":
      return { ...current, tint: change.colour };
    case "sever":
      return copy({
        ...current,
        graph: current.graph.without(...change.bonds),
        anchor: change.anchor,
      });
    default:
      throw RangeError("unknown edit");
  }
}

// A table may compact or relocate rows between edits. Only the provider
// resolves where to publish. No observer is told the row number.
function table() {
  const rows: Panel[] = [];
  let offset = 0;
  function store(start: () => Panel) {
    let reads = 0;
    function allocate(): Location<Panel, Edit> {
      const slot = rows.push(copy(start())) - 1 - offset;
      const index = () => slot + offset;
      return {
        read: () => {
          reads++;
          return copy(rows[index()]!);
        },
        prepare(value) {
          const current = rows[index()]!;
          const next = update(current, value);
          return {
            read: () => copy(next),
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
  return Object.assign(store, {
    move() {
      rows.length++;
      rows.copyWithin(1, 0);
      delete rows[0];
      offset++;
    },
  });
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
    const store = table();
    const fresh = (tint: string) =>
      store(() => ({
        graph: bonded([a, b], bridges),
        anchor: pin.value,
        tint,
      }));
    const row = fresh("red"),
      neighbor = fresh("gold");
    const w = createTimedWorld(Symbol(), step);
    const [ref, peer] = result(
      w.edit(
        (d) => [d.admit(row.allocate), d.admit(neighbor.allocate)] as const,
      ),
    );
    const read = () => result(w.read(ref));
    const initial = read(),
      graph = initial.graph,
      other = result(w.read(peer)).graph;
    const required = result(
      w.connect(
        [
          {
            role: "anchor",
            accepts: (p: Panel) =>
              !!p.anchor && map.sourceAt(p.anchor) !== undefined,
          },
        ],
        { anchor: ref },
      ),
    );
    const topology = accepted(ref, (p) => p.graph, Object.is);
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
        [accepted(ref, (p) => p.anchor!, sameSurfacePoint)],
        (p) => p,
        (s) => points.push(s.result),
      ),
    );
    const query = result(
      w.bind(connectedRegions, ["sheet"], { sheet: ref }, (p) => p.graph),
    );
    function paint(panel: Panel) {
      const colour = lettering<typeof sheet, typeof drawing, string>(
        map,
        (p) => panel.tint + " " + p.local.x + "," + p.local.y,
        "edge",
      );
      return colour(panel.anchor!);
    }
    let events = 0;
    const log = result(
      w.trace([], (r) => {
        events += r.occurrences.length;
      }),
    );
    const upperId = graph.bonds.find((e) => e.key === upper)!.id;
    const lowerId = graph.bonds.find((e) => e.key === lower)!.id;
    function open(point: Spot | undefined, id: BondId, ...others: BondId[]) {
      return w.set(ref, {
        kind: "sever",
        bonds: [id, ...others],
        anchor: point,
      });
    }
    result(open(pin.value, upperId));
    const unique = read();
    const otherReads = neighbor.reads;
    const again = result(w.admit(row.allocate));
    if (
      result(w.read(again)).graph.bonds.length !== 2 ||
      read().graph !== unique.graph
    )
      throw Error("reused live slot");
    result(w.withdraw(again));
    const revision = w.revision;
    store.move();
    if (
      paint(read()) !== "red 3.5,2" ||
      map.pieceFor(read().anchor!.face) !== right ||
      w.revision !== revision
    )
      throw Error("row became identity");
    result(w.set(ref, { kind: "tint", colour: "cyan" }));
    if (
      paint(read()) !== "cyan 3.5,2" ||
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
      w.set(ref, initial).accepted ||
      // @ts-expect-error An unknown command must not restore a prior graph.
      w.set(ref, { ...initial, kind: "unknown" }).accepted ||
      open(pin.value, upperId).accepted ||
      open(pin.value, lowerId, lowerId).accepted ||
      open(pin.value, other.bonds[1]!.id).accepted
    )
      throw Error("invalid command was published");
    const unprinted = map.survivors(mark(0.5, 2));
    if (unprinted.kind !== "unique") throw Error("expected left face");
    const misplaced = open({ ...unprinted.value, face: right.front }, lowerId);
    if (misplaced.accepted || misplaced.cause !== "incompatible endpoint")
      throw Error("wrong side of material received the pin");
    const veto = open(choose(0.5), lowerId);
    if (
      veto.accepted ||
      veto.cause !== "incompatible endpoint" ||
      w.revision !== before ||
      read().graph !== unique.graph ||
      paint(read()) !== "cyan 3.5,2" ||
      w.time.wake ||
      counts.join() !== "2/1,1/1" ||
      events
    )
      throw Error("ambiguous edit leaked");
    const chosen = choose(0.5, right.front)!;
    result(open(chosen, lowerId));
    const pair = result(w.evaluate(query));
    if (
      pair.length !== 2 ||
      !pair.some((c) => c[0] === a) ||
      !pair.some((c) => c[0] === b) ||
      paint(read()) !== "cyan 2,0.5" ||
      counts.join() !== "2/1,1/1,0/2"
    )
      throw Error("wrong accepted groups");
    result(w.set(ref, { kind: "pin", anchor: choose(3.5, right.front) }));
    result(w.set(ref, { kind: "pin", anchor: choose(3.5, left.front) }));
    if (
      points.map((p) => paint({ ...initial, anchor: p })).join() !==
        "red 3.5,2,red 2,0.5,red 2,3.5,red 2,3.5" ||
      map.pieceFor(points.at(-1)!.face) !== left ||
      counts.length !== 3 ||
      neighbor.reads !== otherReads ||
      w.time.wake ||
      w.needsCalculation
    )
      throw Error("endpoint became topology");
    const reads = row.reads;
    const quiet = w.time.advance(360000);
    result(quiet);
    if (
      quiet.occurrences.length ||
      row.reads !== reads ||
      events ||
      w.time.wake ||
      paint(result(w.read(peer))) !== "gold 3.5,2" ||
      survey.failure ||
      anchor.failure ||
      log.failure
    )
      throw Error("spurious work or failure");
    result(w.withdraw(required));
    result(w.withdraw(query));
    result(w.withdraw(ref));
    const replacement = result(w.admit(fresh("red").allocate));
    // @ts-expect-error The single allocation has the same restricted writes.
    if (w.set(replacement, initial).accepted)
      throw Error("restored a historical graph");
    const unavailable = w.checkpoint({ guarantee: "exact", version: "press" });
    if (
      unavailable.accepted ||
      unavailable.cause !== "continuation unavailable" ||
      (unavailable.target !== replacement && unavailable.target !== peer)
    )
      throw Error("stock has no full restore operation");
    const remove = (id: BondId) =>
      w.set(replacement, { kind: "sever", bonds: [id], anchor: pin.value });
    if (remove(lowerId).accepted) throw Error("revived an old command");
    result(remove(result(w.read(replacement)).graph.bonds[0]!.id));
    result(w.dispose());
    if (
      paint(unique) !== "red 3.5,2" ||
      connectedRegions(unique.graph).length !== 1
    )
      throw Error("lost retained material");
  }
