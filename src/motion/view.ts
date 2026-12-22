import { displayWake } from "../render/animation-scheduler.js";
import { frameDeadline } from "../render/frame-deadline.js";
import {
  bind,
  type Active,
  type Behavior,
  type RejectedInput,
} from "./behavior.js";
import type {
  Drawing,
  Hand,
  LayoutHost,
  Presenter,
  Sample,
  Pose,
} from "./host.js";
import {
  type Control,
  type Input,
  type Dispose,
  type Source,
  type ControlContent,
  observations,
  source,
} from "./inputs.js";
import type { Beam } from "./optics.js";
import type { Fit, Point } from "./geometry.js";
import { Mechanics, type Part, initialize } from "./rigid.js";
import { metres } from "./geometry.js";
import { Timeline } from "./time.js";

type Participation = "waiting" | "active" | "detached";
export interface Attachment {
  /** Simulation seconds at the request boundary, even while waiting for a slot. */
  readonly requestedAt: number;
  readonly state: Source<Participation>;
  detach(): void;
}
type End = { state: "disposed" } | { state: "failed"; cause: unknown };
type Unavailable =
  | { state: "suspended" }
  | { state: "stale"; cause: unknown; retry: boolean };
// [LAW:types-are-the-program] A current display has exactly one accepted
// fit. A stale display can keep simulating, but it cannot paint or act on
// that fit. An unrecoverable solver failure releases the world.
type Live =
  | {
      world: Mechanics;
      status: { state: "current"; rejected: readonly RejectedInput[] };
      fit: Fit;
    }
  | { world: Mechanics; status: Unavailable };
type Phase = { status: { state: "pending" } | End } | Live;
export type Status = Phase["status"];
export class AttachmentConflict extends Error {
  constructor(
    readonly control: Control,
    readonly property: symbol,
  ) {
    super("Placement already has an owner for " + String(property));
    this.name = "AttachmentConflict";
  }
}
export interface View {
  readonly status: Source<Status>;
  readonly frame: Source<Sample>;
  /** Date a synchronous group of commands at the same instant in this view. */
  batch(commands: () => void): void;
  attach(behavior: Behavior): Attachment;
  dispose(): void;
}

interface Binding extends Attachment {
  recipe: Behavior;
  readonly active: Active | undefined;
  activate(world: Mechanics): void;
  deactivate(): void;
}

const empty: Sample = {
  seconds: 0,
  suspendedSeconds: 0,
  awake: false,
  pose: () => undefined,
  air: () => undefined,
};

function pictureOf(world: Mechanics) {
  const poses = new Map<Control, Pose>();
  const visible: Array<[Control, Drawing]> = [];
  for (const [control, part] of world.parts) {
    const pose = {
      ...part.state(),
      support: metres(part.slot.center),
      presence: part.presence,
      normalImpulse: part.normalImpulse,
      normalTotal: part.normalTotal,
      lastContact: part.lastContact,
      airLoad: part.airLoad,
      liquid: part.liquid,
    };
    poses.set(control, pose);
    if (pose.presence === "hidden") continue;
    visible.push([
      control,
      {
        content: part.content,
        finish: part.finish,
        slot: part.slot,
        pose,
        aperture: part.aperture,
      },
    ]);
  }
  // [LAW:one-source-of-truth] One order for paint, occlusion and
  // picking. Layout breaks ties. An inert exit is behind every live face.
  visible.sort(
    ([, a], [, b]) =>
      Number(b.pose.presence === "exiting") -
        Number(a.pose.presence === "exiting") ||
      a.finish.depth - b.finish.depth,
  );
  return { drawings: new Map(visible), poses };
}

// [LAW:decomposition] Watch the requested row before its first read. An
// invalid reading can repair itself even if no fit has been accepted yet.
function readings(order: Input<readonly Control[]>, invalidate: Dispose) {
  const row = source(order);
  const subscriptions = new Map<Control, Dispose>();
  const unsubscribe = row.subscribe(invalidate);
  return {
    read() {
      const controls = row.get();
      const active = new Set(controls);
      if (active.size !== controls.length)
        throw Error("Duplicate placement in one layout");
      for (const [c, stop] of subscriptions)
        if (!active.has(c)) {
          stop();
          subscriptions.delete(c);
        }
      for (const c of active)
        if (!subscriptions.has(c))
          subscriptions.set(c, c.content.subscribe(invalidate));
      return new Map(controls.map((c) => [c, c.content.get()]));
    },
    dispose() {
      unsubscribe();
      for (const stop of subscriptions.values()) stop();
      subscriptions.clear();
    },
  };
}

export function mount(
  host: LayoutHost,
  order: Input<readonly Control[]>,
): View {
  let batchTime: number | undefined;
  const displayTime = () => host.clock.performance.now();
  const now = () => batchTime ?? displayTime();
  const timeline = new Timeline();
  const { state, commit } = observations();
  const lifecycle = state<Phase>({ status: { state: "pending" } });
  const phase = lifecycle.read.get;
  const frame = state(empty);
  const bindings = new Set<Binding>();
  let repaint = false;
  let hand: { owner: Control; release: Dispose } | undefined;

  const presenter: Presenter = host.connect({ grab, invalidate });
  const row = readings(order, invalidate);
  const wake = displayWake(host.clock, displayTime, paint);

  function close(status: End, world?: Mechanics) {
    commit(() => {
      lifecycle.end({ status });
      wake.dispose();
      row.dispose();
      presenter.dispose();
      hand = undefined;
      // [LAW:single-enforcer] World teardown owns all remaining joints.
      world?.joints.close();
      for (const binding of bindings) binding.detach();
      world?.dispose();
      frame.end(
        status.state === "failed"
          ? { ...frame.read.get(), awake: false }
          : empty,
      );
    });
  }

  function schedule(at: number) {
    const current = phase();
    if (!("world" in current)) return;
    if (current.status.state === "suspended") wake.request(Infinity);
    else if (timeline.awake || repaint) wake.request(at);
    else if ("fit" in current) wake.request(current.fit.validUntil * 1000);
    else wake.request(current.status.retry ? at : Infinity);
  }

  // [LAW:single-enforcer] Every dated turn catches up once under the old
  // inputs. A failed world cannot be resumed from a partial solver step.
  function turn(world: Mechanics, apply: (at: number) => void) {
    commit(() => {
      try {
        const at = now();
        if (phase().status.state === "suspended") timeline.suspendThrough(at);
        else timeline.advance(at, () => world.step());
        apply(at);
        schedule(at);
      } catch (cause) {
        close({ state: "failed", cause }, world);
      }
    });
  }
  function disturb(world: Mechanics, at: number) {
    world.wake();
    timeline.wake(at);
  }
  // [LAW:no-ambient-temporal-coupling] A lamp edit schedules a picture.
  // Waking the solver would add elapsed time to an otherwise still view.
  function redraw() {
    repaint = true;
  }
  function change(apply: Dispose, wake = disturb) {
    const current = phase();
    if ("world" in current)
      turn(current.world, (at) => {
        apply();
        wake(current.world, at);
      });
  }

  function grab(
    control: Control,
    local: Point,
    point: Point,
  ): Hand | undefined {
    const current = phase();
    if (!("fit" in current)) return;
    const site = current.world.parts.get(control);
    if (!site?.draggable || site.presence !== "visible") return;
    hand?.release();
    let target = point;
    let spring: Dispose;
    const grip = {
      owner: control,
      release() {
        if (hand !== grip) return;
        hand = undefined;
        change(spring);
      },
      move(next: Point) {
        if (hand === grip)
          change(() => {
            target = next;
          });
      },
    };
    change(() => {
      spring = site.hold(local, () => target);
      hand = grip;
    });
    return grip;
  }

  // [LAW:no-silent-failure] Untrusted geometry or a failed draw revokes gestures.
  // Give a new failure one display tick. A failed retry needs a new cause.
  function withdraw(world: Mechanics, status: Unavailable) {
    lifecycle.set({ world, status });
    presenter.cancel();
    hand?.release();
  }

  function publish(world: Mechanics, fit: Fit, retry: boolean) {
    repaint = false;
    const fields = world.air.snapshot();
    const picture = pictureOf(world);
    const lights: Beam[] = [];
    const rejected: RejectedInput[] = [];
    for (const { active } of bindings) {
      if (active?.kind === "light") {
        const beam = active.emit(picture.drawings);
        if (beam) lights.push(beam);
      }
      if (active && "rejected" in active && active.rejected)
        rejected.push(active.rejected);
    }
    try {
      presenter.present({
        drawings: picture.drawings,
        lights,
        fit,
        fixtures: world.joints.fixtures(),
        fields,
      });
    } catch (cause) {
      withdraw(world, { state: "stale", cause, retry });
      return;
    }
    const current = phase();
    // [LAW:no-silent-failure] Rejected settings are visible even while
    // the last accepted properties keep the current picture interactive.
    if (
      "fit" in current &&
      current.status.rejected.length === rejected.length &&
      rejected.every((issue, i) => issue === current.status.rejected[i])
    )
      current.fit = fit;
    else lifecycle.set({ world, status: { state: "current", rejected }, fit });
    frame.set({
      seconds: world.seconds,
      suspendedSeconds: timeline.suspendedSeconds,
      awake: timeline.awake,
      pose: (c) => picture.poses.get(c),
      air: (key) => fields.get(key),
    });
  }

  function refit(world: Mechanics, at: number, retry: boolean) {
    repaint = false;
    let contents: Map<Control, ControlContent>;
    let fit: Fit;
    try {
      contents = row.read();
      const measured = presenter.fit(
        Array.from(contents, ([control, content]) => ({ control, content })),
        at / 1000,
      );
      if (!measured) {
        withdraw(world, { state: "suspended" });
        return;
      }
      // [LAW:parse-dont-validate] A rejected fit cannot resize an active
      // medium independently of its controls and support geometry.
      const { x, y } = measured.extent;
      if (!Number.isFinite(x + y) || x < 0 || y < 0)
        throw new RangeError("Invalid layout extent");
      fit = {
        slots: measured.slots,
        extent: measured.extent,
        owns: (c, at) => measured.owns(c, at),
        validUntil: frameDeadline(measured.validUntil),
      };
      if (fit.slots.size !== contents.size)
        throw Error("Unexpected layout membership");
      for (const c of contents.keys())
        if (!fit.slots.has(c)) throw Error("Missing layout entry");
    } catch (cause) {
      withdraw(world, { state: "stale", cause, retry });
      return;
    }

    // [LAW:one-source-of-truth] A valid layout commits physical targets.
    // Rendering may fail independently. Only a successful presentation
    // publishes its geometry, hit bindings and frame to observers.
    if (hand && !fit.slots.get(hand.owner)) hand.release();
    for (const binding of bindings)
      if (binding.recipe.controls.some((c) => !contents.has(c)))
        binding.deactivate();
    if (world.fit(fit.slots, contents, fit.extent)) disturb(world, at);
    for (const binding of bindings) binding.activate(world);
    publish(world, fit, retry);
  }

  function paint() {
    const current = phase();
    if (!("world" in current)) return;
    turn(current.world, (at) => {
      if ("fit" in current) {
        if (at >= current.fit.validUntil * 1000) refit(current.world, at, true);
        else publish(current.world, current.fit, true);
      } else if (
        current.status.state === "stale" &&
        (current.status.retry || repaint)
      )
        refit(current.world, at, false);
    });
  }
  function invalidate() {
    const current = phase();
    if ("world" in current)
      turn(current.world, (at) => refit(current.world, at, true));
  }

  function attach(recipe: Behavior): Attachment {
    const current = phase();
    if (
      current.status.state === "disposed" ||
      current.status.state === "failed"
    )
      throw Error("The view has ended");
    // [LAW:single-enforcer] The binding reserves a property even while
    // its control has no slot. Distinct views own distinct reservations.
    const writer = recipe.kind === "writer" ? recipe : undefined;
    if (writer)
      for (const { recipe: other } of bindings)
        if (
          other.kind === "writer" &&
          other.controls[0] === writer.controls[0] &&
          other.property === writer.property
        )
          throw new AttachmentConflict(writer.controls[0], writer.property);
    const participation = state<Participation>("waiting");
    let active: Active | undefined;
    // [LAW:one-source-of-truth] Record the command after catch-up on the
    // simulation clock. A pending view has yet to take its first step.
    const request = recipe.affects === "motion" ? disturb : redraw;
    const edit = (apply: Dispose) => change(apply, request);
    let requestedAt = 0;
    const handle: Binding = {
      get requestedAt() {
        return requestedAt;
      },
      recipe,
      get active() {
        return active;
      },
      state: participation.read,
      activate(world) {
        const starting = !active;
        if (!active) {
          const sites = recipe.controls
            .map((c) => world.parts.get(c))
            .filter((p): p is Part => !!p && p.presence !== "exiting");
          if (sites.length !== recipe.controls.length) return;
          active = recipe[bind](sites, edit, world.air);
          participation.set("active");
        }
        // [LAW:one-source-of-truth] Initial binding, refit and input
        // invalidation all read the same value before publishing.
        const changed = active.kind === "writer" && active.refresh();
        if (starting || changed) request(world, now());
      },
      // [LAW:composability] A short exit drops only the subscription.
      deactivate() {
        if (!active) return;
        active.stop();
        active = undefined;
        participation.set("waiting");
      },
      detach() {
        if (!bindings.delete(handle)) return;
        const owner = phase();
        // Detach releases even a retained property. On close the world
        // itself is leaving and only the subscription needs cleanup.
        if ("world" in owner && (active || writer)) {
          edit(() => {
            active?.stop();
            if (writer) {
              const site = owner.world.parts.get(writer.controls[0]);
              if (site) writer.clear(site);
            }
          });
        } else active?.stop();
        active = undefined;
        if (
          hand &&
          "world" in owner &&
          !owner.world.parts.get(hand.owner)?.draggable
        )
          hand.release();
        participation.end("detached");
      },
    };
    bindings.add(handle);
    if ("world" in current)
      turn(current.world, () => {
        requestedAt = current.world.seconds;
        handle.activate(current.world);
      });
    return handle;
  }

  initialize().then(
    () => {
      if (phase().status.state !== "pending") return;
      let world: Mechanics;
      try {
        world = new Mechanics();
      } catch (cause) {
        close({ state: "failed", cause });
        return;
      }
      turn(world, (at) => refit(world, at, true));
    },
    (cause: unknown) => {
      if (phase().status.state === "pending") close({ state: "failed", cause });
    },
  );

  return {
    status: { get: () => phase().status, subscribe: lifecycle.read.subscribe },
    frame: frame.read,
    attach,
    batch(commands) {
      // [LAW:no-ambient-temporal-coupling] A slow command cannot split
      // one intervention across solver steps. Preserve occurrence order.
      commit(() => {
        const previous = batchTime;
        batchTime = now();
        try {
          commands();
        } finally {
          batchTime = previous;
        }
      });
    },
    dispose() {
      const current = phase();
      if (
        current.status.state === "failed" ||
        current.status.state === "disposed"
      )
        return;
      close(
        { state: "disposed" },
        "world" in current ? current.world : undefined,
      );
    },
  };
}
