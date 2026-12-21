import { AirGrid, type AirSample } from "./air-grid.js";
import { perimeter, exposed } from "./exposure.js";
import type { Control } from "./inputs.js";
import { reduceLoads, siteAt, type BodyState, type Load } from "./loads.js";
import type { Point, Slot } from "./geometry.js";

// [LAW:no-shared-mutable-globals] A recipe shares only this identity.
// Each view independently evolves the gas addressed by that identity.
export const medium = () => Symbol("air");
export type Medium = ReturnType<typeof medium>;
interface Surface {
  control: Control;
  coefficient: number;
}
interface Fan {
  origin: Control | Point;
  offset: Point;
  force(): Point;
}

interface Site {
  p: { control: Control; admission: number; slot: Slot; presence: string };
  state: BodyState;
}

class Field {
  readonly grid = new AirGrid();
  readonly fans = new Set<Fan>();
  readonly surfaces = new Set<Surface>();
  private readonly shapes = new WeakMap<Slot, ReturnType<typeof perimeter>>();
  powered = false;

  // [LAW:no-ambient-temporal-coupling] Deposit sources in spatial order
  // and visit surfaces in body admission order, regardless of subscription.
  prepare(sites: Map<Control, Site>, loads: Map<Control, Load[]>) {
    const grid = this.grid;
    grid.begin();
    this.powered = false;
    const jets = [];
    for (const fan of this.fans) {
      const force = fan.force();
      if (!force.x && !force.y) continue;
      let at: Point;
      if ("content" in fan.origin) {
        const site = sites.get(fan.origin);
        if (!site) continue;
        at = siteAt(site.state, fan.offset).point;
      } else at = fan.origin;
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
      if (grid.supply(at, force)) this.powered = true;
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
    let damping = 0,
      travel = 0;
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
  private size: Point | undefined;

  resize(size: Point | undefined) {
    this.size = size;
    let changed = false;
    if (size)
      for (const { grid } of this.fields.values())
        if (grid.resize(size)) changed = true;
    return changed;
  }
  private field(key: Medium) {
    let field = this.fields.get(key);
    if (!field) {
      if (!this.size)
        throw Error("An air field needs a fitted physical extent");
      field = new Field();
      field.grid.resize(this.size);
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

  prepare(all: readonly Site[]) {
    if (!this.fields.size) return;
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
    const bodies = new Map<Control, Load>();
    for (const [key, list] of loads) bodies.set(key, reduceLoads(list));
    // Bound both ends of every simultaneous exchange plus face transport.
    return { bodies, rate: Math.max(travel, (damping + transport) / 0.8) };
  }

  advance(dt: number) {
    let quiet = true;
    for (const [key, field] of this.fields) {
      field.grid.advance(dt);
      if (!field.grid.quiet || field.powered) quiet = false;
      else if (!field.fans.size && !field.surfaces.size)
        this.fields.delete(key);
    }
    return quiet;
  }

  snapshot() {
    const samples = new Map<Medium, AirSample>();
    for (const [key, field] of this.fields)
      samples.set(key, field.grid.snapshot());
    return samples;
  }
}
