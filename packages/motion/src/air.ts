import type { RigidBody, Vector } from "@dimforge/rapier2d-compat";
import { coordinates, type Cut } from "./geometry.js";
import { MotionError, type Vec } from "./contract.js";
import type { AirSettings, Atmosphere, Fan, Wind } from "./values.js";

export function sameAir(a?: Atmosphere, b?: Atmosphere) {
  return (
    a === b ||
    !!(
      a &&
      b &&
      a.grid === b.grid &&
      a.fans.length === b.fans.length &&
      a.fans.every((f, i) => {
        const g = b.fans[i]!;
        return f.at === g.at && f.x === g.x && f.y === g.y;
      })
    )
  );
}

class Cells {
  readonly mass: Float64Array;
  readonly x: Float64Array;
  readonly y: Float64Array;
  constructor(readonly grid: AirSettings) {
    const n = grid.columns * grid.rows;
    this.mass = new Float64Array(n).fill(
      grid.density * grid.depth * grid.spacing ** 2,
    );
    this.x = new Float64Array(n);
    this.y = new Float64Array(n);
  }
  copy(other: Cells) {
    this.mass.set(other.mass);
    this.x.set(other.x);
    this.y.set(other.y);
    return this;
  }
}

interface LiveWall {
  low: number;
  high: number;
  body: RigidBody;
}
interface Boundary {
  low: number;
  high: number;
  origin: Vector;
  spin: number;
}

// Each clipped axis can contribute one wall. Combine contributions to the
// same body at their weighted centre before evaluating effective mass.
class WallLoad {
  body: RigidBody | undefined;
  weight = 0;
  point = { x: 0, y: 0 };
  speed = { x: 0, y: 0 };
  private impulse = { x: 0, y: 0 };
  bind(body: RigidBody, p: Vector, w: number) {
    const sum = this.weight + w;
    this.body = body;
    this.point.x += ((p.x - this.point.x) * w) / sum;
    this.point.y += ((p.y - this.point.y) * w) / sum;
    this.weight = sum;
    body.velocityAtPoint(this.point, this.speed);
  }
  inverse(x: number, y: number) {
    const b = this.body!;
    if (!b.isDynamic() || !(x || y)) return 0;
    const centre = b.worldCom(this.impulse);
    const lever = (this.point.x - centre.x) * y - (this.point.y - centre.y) * x;
    return (
      this.weight ** 2 *
      (b.invMass() + (b.invPrincipalInertia() * lever ** 2) / (x * x + y * y))
    );
  }
  apply(x: number, y: number, out: ReturnType<typeof totals>) {
    const b = this.body!,
      j = this.impulse;
    j.x = x * this.weight;
    j.y = y * this.weight;
    const moment = this.point.x * j.y - this.point.y * j.x;
    const work = j.x * this.speed.x + j.y * this.speed.y;
    if (b.isDynamic()) {
      b.applyImpulseAtPoint(j, this.point, true);
      const after = b.velocityAtPoint(this.point, this.speed);
      out.solidX += j.x;
      out.solidY += j.y;
      out.solidMoment += moment;
      out.solidWork += (work + j.x * after.x + j.y * after.y) / 2;
    } else {
      out.supportX -= j.x;
      out.supportY -= j.y;
      out.supportMoment -= moment;
      out.supportWork -= work;
    }
  }
}

// [LAW:one-source-of-truth] Extend the cell centres one interval into the
// ambient reservoir. Bilinear weights then reproduce both coordinates even
// within half a cell of an edge, where clamping would shift the lever arm.
class Stencil {
  private readonly indices = new Int32Array(4);
  private readonly weights = new Float64Array(4);
  x = 0;
  y = 0;
  density = 0;
  private cellInverse = 0;
  private readonly loads = [new WallLoad(), new WallLoad()];
  private count = 0;
  private readonly p = { x: 0, y: 0 };
  inverseMass(x: number, y: number) {
    let inverse = this.cellInverse;
    for (let i = 0; i < this.count; i++)
      inverse += this.loads[i]!.inverse(x, y);
    return inverse;
  }
  private outside = 0;
  private outsideX = 0;
  private outsideY = 0;
  locate(
    c: Cells,
    x: number,
    y: number,
    crossings: ReadonlyMap<number, Boundary | LiveWall>,
  ) {
    const { spacing: h, columns: w, rows: r, density, depth } = c.grid;
    if (x < 0 || y < 0 || x >= w * h || y >= r * h) return;
    const u = x / h - 0.5,
      v = y / h - 0.5;
    const i = Math.floor(u),
      j = Math.floor(v);
    const row = Math.max(0, Math.min(r - 1, Math.round(v))),
      col = Math.max(0, Math.min(w - 1, Math.round(u)));
    const ix = 2 * (row * w + i),
      iy = 2 * (j * w + col) + 1;
    const wallX = i >= 0 && i + 1 < w ? crossings.get(ix) : undefined;
    const wallY = j >= 0 && j + 1 < r ? crossings.get(iy) : undefined;
    // Clip the interpolation rectangle at each intersected wall. The
    // wall itself is the missing endpoint even in a one-cell channel.
    const left = wallX && u >= wallX.low ? Math.min(u, wallX.high) : i;
    const right = wallX && u < wallX.low ? wallX.low : i + 1;
    const top = wallY && v >= wallY.low ? Math.min(v, wallY.high) : j;
    const bottom = wallY && v < wallY.low ? wallY.low : j + 1;
    const a = (u - left) / (right - left),
      b = (v - top) / (bottom - top);
    this.count = 0;
    this.outside = this.outsideX = this.outsideY = 0;
    this.x = this.y = this.density = this.cellInverse = 0;
    for (let k = 0; k < 4; k++) {
      const col = i + (k & 1),
        row = j + (k >> 1);
      const weight = (k & 1 ? a : 1 - a) * (k & 2 ? b : 1 - b);
      this.weights[k] = weight;
      const px = k & 1 ? right : left,
        py = k & 2 ? bottom : top;
      const edge = px !== col ? wallX : py !== row ? wallY : undefined;
      if (edge && weight) {
        this.indices[k] = -1;
        this.density += weight * density;
        const p = this.p;
        p.x = (px + 0.5) * h;
        p.y = (py + 0.5) * h;
        if ("body" in edge) {
          const { body } = edge;
          let index = 0;
          while (index < this.count && this.loads[index]!.body !== body)
            index++;
          const load = this.loads[index]!;
          if (index === this.count) {
            load.weight = 0;
            this.count++;
          }
          load.bind(body, p, weight);
        } else {
          this.x += weight * (edge.origin.x - edge.spin * p.y);
          this.y += weight * (edge.origin.y + edge.spin * p.x);
        }
        continue;
      }
      if (col < 0 || row < 0 || col >= w || row >= r) {
        this.indices[k] = -1;
        this.outside += weight;
        this.outsideX += weight * (col + 0.5) * h;
        this.outsideY += weight * (row + 0.5) * h;
        this.density += weight * density;
        continue;
      }
      const n = row * w + col,
        m = c.mass[n]!;
      this.indices[k] = n;
      this.x += (weight * c.x[n]!) / m;
      this.y += (weight * c.y[n]!) / m;
      this.density += (weight * m) / (depth * h * h);
      this.cellInverse += (weight * weight) / m;
    }
    for (let n = 0; n < this.count; n++) {
      const load = this.loads[n]!;
      this.x += load.speed.x * load.weight;
      this.y += load.speed.y * load.weight;
    }
    return this;
  }
  add(c: Cells, x: number, y: number, out: ReturnType<typeof totals>) {
    for (let n = 0; n < this.count; n++) this.loads[n]!.apply(x, y, out);
    out.exportedX += x * this.outside;
    out.exportedY += y * this.outside;
    out.exportedMoment += this.outsideX * y - this.outsideY * x;
    for (let k = 0; k < 4; k++) {
      const i = this.indices[k]!;
      if (i < 0) continue;
      c.x[i]! += x * this.weights[k]!;
      c.y[i]! += y * this.weights[k]!;
    }
  }
}

interface Edge {
  a: Vector;
  b: Vector;
}
// Cancel interior triangle edges before sampling the physical perimeter.
export function perimeter(shape: Cut, size: Vec) {
  const edges = new Map<string, [Vec, Vec]>();
  for (const [a, b, c] of shape.triangles) {
    for (const [p, q] of [
      [a, b],
      [b, c],
      [c, a],
    ] as const) {
      const key =
        p[0] < q[0] || (p[0] === q[0] && p[1] < q[1])
          ? `${p}:${q}`
          : `${q}:${p}`;
      if (!edges.delete(key)) edges.set(key, [p, q]);
    }
  }
  const patches: Edge[] = [];
  for (const [p, q] of edges.values()) {
    const [x, y] = coordinates(p, size, shape.interval),
      [u, v] = coordinates(q, size, shape.interval);
    patches.push({ a: { x, y }, b: { x: u, y: v } });
  }
  return patches;
}

function totals() {
  return {
    particleX: 0,
    particleY: 0,
    particleMoment: 0,
    particleWork: 0,
    solidX: 0,
    solidY: 0,
    solidMoment: 0,
    solidWork: 0,
    fanX: 0,
    fanY: 0,
    fanMoment: 0,
    fanWork: 0,
    supportX: 0,
    supportY: 0,
    supportMoment: 0,
    supportWork: 0,
    exportedMass: 0,
    exportedX: 0,
    exportedY: 0,
    exportedMoment: 0,
    steps: 0,
  };
}
interface State {
  cells: Cells;
  quiet: boolean;
  balance: ReturnType<typeof totals>;
}
export interface AirSample
  extends Readonly<ReturnType<typeof totals>>, AirSettings {
  readonly mass: number;
  readonly x: number;
  readonly y: number;
  readonly moment: number;
  at(point: Vec): Wind | undefined;
}

export class AirGrid {
  private cells: Cells;
  private next: Cells;
  private readonly walls = new Map<number, LiveWall>();
  private readonly probe = new Stencil();
  private readonly point = { x: 0, y: 0 };
  private readonly speed = { x: 0, y: 0 };
  private quiet = true;
  private balance = totals();
  constructor(
    readonly grid: AirSettings,
    saved?: State,
  ) {
    this.cells = new Cells(grid);
    this.next = new Cells(grid);
    if (saved) {
      this.cells.copy(saved.cells);
      this.balance = { ...saved.balance };
      this.quiet = saved.quiet;
    }
  }
  get byteLength() {
    return this.cells.mass.byteLength * 3;
  }
  capture(): State {
    return {
      cells: new Cells(this.grid).copy(this.cells),
      balance: { ...this.balance },
      quiet: this.quiet,
    };
  }
  active(fans: readonly Fan[]) {
    return (
      !this.quiet ||
      fans.some(
        (f) =>
          (f.x !== 0 || f.y !== 0) && this.at(f.at[0], f.at[1]) !== undefined,
      )
    );
  }
  at(x: number, y: number) {
    return this.probe.locate(this.cells, x, y, this.walls);
  }
  react(site: Stencil, p: Vector, j: Vector, work: number) {
    const out = this.balance;
    site.add(this.cells, -j.x, -j.y, out);
    out.particleX += j.x;
    out.particleY += j.y;
    out.particleMoment += p.x * j.y - p.y * j.x;
    out.particleWork += work;
  }
  begin() {
    this.walls.clear();
  }
  drive(fans: readonly Fan[], seconds: number) {
    const out = this.balance;
    for (const {
      at: [x, y],
      x: fx,
      y: fy,
    } of fans) {
      if (!fx && !fy) continue;
      const site = this.at(x, y);
      if (!site) continue;
      const jx = fx * seconds,
        jy = fy * seconds;
      out.fanX += jx;
      out.fanY += jy;
      out.fanMoment += x * jy - y * jx;
      out.fanWork +=
        jx * site.x +
        jy * site.y +
        0.5 * (jx * jx + jy * jy) * site.inverseMass(jx, jy);
      site.add(this.cells, jx, jy, out);
    }
  }
  private readonly end = { x: 0, y: 0 };
  // Trace perimeter crossings of the links between adjacent cell centres.
  // A plate thinner than a cell still separates its two sides.
  impose(body: RigidBody, edges: readonly Edge[]) {
    const { spacing: h, columns: w, rows: r } = this.grid;
    for (const edge of edges) {
      const a = body.worldPoint(edge.a, this.point),
        b = body.worldPoint(edge.b, this.end);
      for (let axis = 0; axis < 2; axis++) {
        const u = (axis ? a.x : a.y) / h - 0.5,
          v = (axis ? b.x : b.y) / h - 0.5;
        const x = (axis ? a.y : a.x) / h - 0.5,
          y = (axis ? b.y : b.x) / h - 0.5;
        const stop = Math.min(axis ? w : r, Math.ceil(Math.max(u, v)));
        for (let j = Math.max(0, Math.ceil(Math.min(u, v))); j < stop; j++) {
          const crossing = x + ((j - u) * (y - x)) / (v - u),
            i = Math.floor(crossing);
          if (i >= 0 && i + 1 < (axis ? r : w)) {
            const id = 2 * (axis ? i * w + j : j * w + i) + axis;
            // A subcell plate can enter and exit the same link. Preserve
            // both interfaces, independent of the triangle traversal order.
            const wall = this.walls.get(id);
            if (wall?.body === body) {
              wall.low = Math.min(wall.low, crossing);
              wall.high = Math.max(wall.high, crossing);
            } else this.walls.set(id, { body, low: crossing, high: crossing });
          }
        }
      }
    }
  }

  // [LAW:single-enforcer] One Rusanov flux per face. Use a common signal
  // speed so transverse diffusion telescopes across each complete row/column.
  private transport(dt: number, speed: number) {
    const old = this.cells,
      next = this.next.copy(old),
      out = this.balance;
    const {
      columns: w,
      rows: r,
      spacing: h,
      soundSpeed: c,
      density,
      depth,
    } = this.grid;
    const ambient = density * h * h * depth,
      half = dt / (2 * h);
    const walls = this.walls,
      point = this.point,
      velocity = this.speed,
      reaction = this.end;
    function face(
      a: number,
      b: number,
      horizontal: boolean,
      gx: number,
      gy: number,
    ) {
      const ma = a < 0 ? ambient : old.mass[a]!,
        mb = b < 0 ? ambient : old.mass[b]!;
      const ax = old.x[a] ?? 0,
        ay = old.y[a] ?? 0,
        bx = old.x[b] ?? 0,
        by = old.y[b] ?? 0;
      const pa = horizontal ? ax : ay,
        pb = horizontal ? bx : by,
        u = pa / ma,
        v = pb / mb;
      const wall =
        walls.size &&
        a >= 0 &&
        b >= 0 &&
        walls.get(2 * a + (horizontal ? 0 : 1))?.body;
      if (wall) {
        // Split the face flux into two one-sided wall tractions. No mass
        // crosses the wall. Each side sees only its own state and the wall
        // velocity. The sum of the two tractions reacts on the support.
        point.x = ((a % w) + (horizontal ? 1 : 0.5)) * h;
        point.y = (Math.floor(a / w) + (horizontal ? 0.5 : 1)) * h;
        wall.velocityAtPoint(point, velocity);
        const k = 2 * half,
          pressA = c * c * (ma - ambient),
          pressB = c * c * (mb - ambient);
        const lx =
          k *
          ((u + speed) * ax -
            speed * ambient * velocity.x +
            (horizontal ? pressA : 0));
        const ly =
          k *
          ((u + speed) * ay -
            speed * ambient * velocity.y +
            (horizontal ? 0 : pressA));
        const rx =
          k *
          ((v - speed) * bx +
            speed * ambient * velocity.x +
            (horizontal ? pressB : 0));
        const ry =
          k *
          ((v - speed) * by +
            speed * ambient * velocity.y +
            (horizontal ? 0 : pressB));
        const jx = rx - lx,
          jy = ry - ly;
        if (wall.isDynamic()) {
          // [LAW:one-source-of-truth] Both face tractions use the same
          // midpoint wall velocity. Solve the rank-one rotational term
          // about Rapier's COM, then split the correction equally. This
          // keeps the transverse flux (and thus its moment) unchanged.
          const centre = wall.worldCom(reaction);
          const qx = centre.y - point.y,
            qy = point.x - centre.x;
          const coupling = k * speed * ambient;
          const linear = 1 + coupling * wall.invMass(),
            angular = coupling * wall.invPrincipalInertia();
          const turn =
            (angular * (qx * jx + qy * jy)) /
            (linear + angular * (qx * qx + qy * qy));
          const x = (jx - qx * turn) / linear,
            y = (jy - qy * turn) / linear;
          const dx = (x - jx) / 2,
            dy = (y - jy) / 2;
          next.x[a]! += dx - lx;
          next.y[a]! += dy - ly;
          next.x[b]! += dx + rx;
          next.y[b]! += dy + ry;
          reaction.x = -x;
          reaction.y = -y;
          wall.applyImpulseAtPoint(
            reaction,
            point,
            wall.isSleeping() && (x !== 0 || y !== 0),
          );
          out.solidX -= x;
          out.solidY -= y;
          out.solidMoment -= point.x * y - point.y * x;
          out.solidWork -=
            x * (velocity.x + dx / coupling) + y * (velocity.y + dy / coupling);
        } else {
          next.x[a]! -= lx;
          next.y[a]! -= ly;
          next.x[b]! += rx;
          next.y[b]! += ry;
          out.supportX += jx;
          out.supportY += jy;
          out.supportMoment += point.x * jy - point.y * jx;
          out.supportWork += jx * velocity.x + jy * velocity.y;
        }
        return;
      }
      const pressure = c * c * (ma + mb - 2 * ambient);
      const dm = half * (pa + pb + speed * (ma - mb));
      const dx =
        half *
        (u * ax + v * bx + speed * (ax - bx) + (horizontal ? pressure : 0));
      const dy =
        half *
        (u * ay + v * by + speed * (ay - by) + (horizontal ? 0 : pressure));
      if (a >= 0) {
        next.mass[a]! -= dm;
        next.x[a]! -= dx;
        next.y[a]! -= dy;
      }
      if (b >= 0) {
        next.mass[b]! += dm;
        next.x[b]! += dx;
        next.y[b]! += dy;
      }
      if (a < 0 || b < 0) {
        const sign = a < 0 ? -1 : 1;
        out.exportedMass += sign * dm;
        out.exportedX += sign * dx;
        out.exportedY += sign * dy;
        out.exportedMoment += sign * h * (gx * dy - gy * dx);
      }
    }
    for (let j = 0; j < r; j++) {
      const start = j * w;
      face(-1, start, true, -0.5, j + 0.5);
      for (let i = start; i < start + w - 1; i++) face(i, i + 1, true, 0, 0);
      face(start + w - 1, -1, true, w + 0.5, j + 0.5);
    }
    for (let i = 0; i < w; i++) {
      face(-1, i, false, i + 0.5, -0.5);
      for (let j = i; j < w * (r - 1); j += w) face(j, j + w, false, 0, 0);
      face(i + w * (r - 1), -1, false, i + 0.5, r + 0.5);
    }
    this.cells = next;
    this.next = old;
    out.steps++;
  }
  advance(seconds: number) {
    const { spacing: h, soundSpeed: c, density, depth } = this.grid;
    const ambient = density * h * h * depth;
    for (;;) {
      let fastest = 0,
        pressure = 0;
      const { mass, x, y } = this.cells;
      for (let i = 0; i < mass.length; i++) {
        const m = mass[i]!;
        if (!(m > 0)) throw new MotionError("Nonpositive air mass");
        fastest = Math.max(fastest, Math.abs(x[i]!) / m, Math.abs(y[i]!) / m);
        pressure = Math.max(pressure, Math.abs(m - ambient) / ambient);
      }
      if (!Number.isFinite(fastest))
        throw new MotionError("Nonfinite air velocity");
      if (seconds <= 0) {
        this.walls.clear();
        this.quiet = fastest < 0.0001 && pressure * c < 0.0001;
        return;
      }
      const speed = c + fastest,
        dt = Math.min(seconds, (0.45 * h) / speed);
      this.transport(dt, speed);
      seconds -= dt;
    }
  }
  sample(): AirSample {
    // Freeze boundary velocities with the accepted pose. A later refit,
    // disposal or fork must never reach through an observation into Rapier.
    const crossings = new Map<number, Boundary>();
    let previous: RigidBody | undefined,
      origin = { x: 0, y: 0 },
      spin = 0;
    for (const [id, { body, low, high }] of this.walls) {
      if (previous !== body) {
        origin = body.velocityAtPoint({ x: 0, y: 0 });
        spin = body.angvel();
        previous = body;
      }
      crossings.set(id, { low, high, origin, spin });
    }
    this.walls.clear();
    const { cells, balance } = this.capture(),
      { columns: w, spacing: h } = this.grid;
    this.balance = totals();
    let mass = 0,
      x = 0,
      y = 0,
      moment = 0;
    for (let i = 0; i < cells.mass.length; i++) {
      mass += cells.mass[i]!;
      x += cells.x[i]!;
      y += cells.y[i]!;
      moment +=
        h *
        (((i % w) + 0.5) * cells.y[i]! -
          (Math.floor(i / w) + 0.5) * cells.x[i]!);
    }
    return {
      ...this.grid,
      ...balance,
      mass,
      x,
      y,
      moment,
      at([u, v]) {
        const s = new Stencil().locate(cells, u, v, crossings);
        return s && { x: s.x, y: s.y, density: s.density };
      },
    };
  }
}
