import { AirGrid, type GasSample } from "./air-grid.js";
import {
  Population,
  collect,
  type Impact,
  type Burst,
  type ParticleSample,
} from "./particles.js";
import type { Collector } from "./sweep.js";
import { perimeter, exposed } from "./exposure.js";
import type { Control } from "./inputs.js";
import {
  reduceLoads,
  noLoad,
  siteAt,
  type BodyState,
  type Kinematics,
  type Load,
} from "./loads.js";
import type { Point, Slot, Presence } from "./geometry.js";

// [LAW:no-shared-mutable-globals] A recipe shares only this identity.
// Each view independently evolves the gas addressed by that identity.
export const medium = () => Symbol("air");
export type Medium = ReturnType<typeof medium>;
export interface AirSample extends GasSample {
  readonly particles: ParticleSample;
}
interface Surface {
  control: Control;
  coefficient: number;
}
type Fan = ({ at: Point } | { origin: Control; offset: Point }) & {
  force(): Point;
};

interface Site {
  p: { control: Control; admission: number; slot: Slot; presence: Presence };
  state: BodyState;
}

class Field {
  readonly grid: AirGrid;
  readonly particles = new Population();
  readonly emitters = new Set<symbol>();
  constructor(size: Point) {
    this.grid = new AirGrid(size);
  }
  readonly fans = new Set<Fan>();
  readonly surfaces = new Set<Surface>();
  private readonly shapes = new WeakMap<Slot, ReturnType<typeof perimeter>>();
  private outside = 0;
  snapshot(): AirSample {
    return {
      ...this.grid.snapshot(this.outside),
      particles: this.particles.snapshot(),
    };
  }

  // [LAW:no-ambient-temporal-coupling] Deposit sources in spatial order
  // and visit surfaces in body admission order, regardless of subscription.
  prepare(sites: Map<Control, Site>, loads: Map<Control, Load[]>) {
    const grid = this.grid;
    grid.begin();
    this.outside = 0;
    const jets = [];
    for (const fan of this.fans) {
      const force = fan.force();
      if (!force.x && !force.y) continue;
      let at: Point;
      if ("origin" in fan) {
        const site = sites.get(fan.origin);
        if (!site) {
          this.outside++;
          continue;
        }
        at = siteAt(site.state, fan.offset).point;
      } else at = fan.at;
      jets.push({ at, force });
    }
    jets.sort(
      (a, b) =>
        a.at.x - b.at.x ||
        a.at.y - b.at.y ||
        a.force.x - b.force.x ||
        a.force.y - b.force.y,
    );
    for (const { at, force } of jets)
      if (!grid.supply(at, force)) this.outside++;
    const surfaces = [];
    for (const { control, coefficient } of this.surfaces) {
      const site = sites.get(control);
      if (site) surfaces.push({ site, coefficient });
    }
    surfaces.sort(
      (a, b) =>
        a.site.p.admission - b.site.p.admission ||
        a.coefficient - b.coefficient,
    );
    let { damping, travel } = this.particles.prepare(grid);
    for (const {
      site: { state, p },
      coefficient,
    } of surfaces) {
      let patches = this.shapes.get(p.slot);
      if (!patches) {
        this.shapes.set(p.slot, (patches = perimeter(p.slot, grid.spacing)));
      }
      const result = exposed(grid, state, patches, coefficient);
      const list = loads.get(p.control) ?? [];
      list.push(...result.loads);
      loads.set(p.control, list);
      damping += result.damping;
      travel = Math.max(travel, result.travel);
    }
    return { damping, travel };
  }
}

export class Atmosphere {
  private fields = new Map<Medium, Field>();
  private size: Point = { x: 0, y: 0 };

  resize(size: Point) {
    this.size = size;
    let changed = false;
    for (const { grid, particles } of this.fields.values()) {
      const count = particles.count;
      particles.crop(size);
      if (count !== particles.count) changed = true;
      if (grid.resize(size)) changed = true;
    }
    return changed;
  }
  private field(key: Medium) {
    let field = this.fields.get(key);
    if (!field) {
      field = new Field(this.size);
      this.fields.set(key, field);
    }
    return field;
  }
  flow(key: Medium, fan: Fan) {
    const { fans } = this.field(key);
    fans.add(fan);
    return () => {
      fans.delete(fan);
    };
  }
  expose(key: Medium, surface: Surface) {
    const { surfaces } = this.field(key);
    surfaces.add(surface);
    return () => {
      surfaces.delete(surface);
    };
  }

  emitter(key: Medium) {
    const field = this.field(key);
    const token = Symbol();
    field.emitters.add(token);
    return {
      emit: (origin: Kinematics, burst: Burst) =>
        field.particles.emit(this.size, origin, burst),
      detach() {
        field.emitters.delete(token);
      },
    };
  }

  prepare(all: readonly Site[]) {
    if (!this.fields.size) return { rate: 0, load: () => noLoad };
    const sites = new Map<Control, Site>();
    for (const site of all)
      if (site.p.presence === "visible") sites.set(site.p.control, site);
    const loads = new Map<Control, Load[]>();
    let travel = 0,
      damping = 0,
      transport = 0;
    for (const field of this.fields.values()) {
      const result = field.prepare(sites, loads);
      damping += result.damping;
      travel = Math.max(travel, result.travel);
      transport = Math.max(transport, field.grid.frequency);
    }
    // [LAW:single-enforcer] Allow 20% headroom for exchange and
    // transport together. Surface travel can require a shorter interval.
    return {
      load: (control: Control) => reduceLoads(loads.get(control) ?? []),
      rate: Math.max(travel, (damping + transport) / 0.8),
    };
  }

  advance(dt: number, collectors: () => readonly Collector[]) {
    let quiet = true;
    let solids: readonly Collector[] | undefined;
    const impacts: Impact[] = [];
    for (const [key, field] of this.fields) {
      if (field.particles.count)
        field.particles.advance(
          field.grid,
          dt,
          this.size,
          (solids ??= collectors()),
          impacts,
        );
      field.grid.advance(dt);
      if (!field.grid.quiet || field.particles.count) quiet = false;
      // [LAW:carrying-cost] Keep a disconnected wake through decay.
      // Retirement ends this field lifetime and its accounting totals.
      else if (!field.fans.size && !field.surfaces.size && !field.emitters.size)
        this.fields.delete(key);
    }
    if (impacts.length) collect(impacts);
    return quiet;
  }

  snapshot() {
    const samples = new Map<Medium, AirSample>();
    for (const [key, field] of this.fields) samples.set(key, field.snapshot());
    return samples;
  }
}
