import type { AnimationClock } from "../render/animation-scheduler.js";
import { scheduleAnimation } from "../render/animation-scheduler.js";
import { bind, type Behavior } from "./behavior.js";
import type { Drawing, Hand, LayoutHost, Presenter, Sample } from "./host.js";
import {
  type Control,
  type Input,
  type Dispose,
  type Source,
  type ControlContent,
  state,
  source,
} from "./inputs.js";
import type { Entry, Fit, Point } from "./geometry.js";
import { Mechanics, type Part, aperture, initialize, metres } from "./rigid.js";
import { Timeline } from "./time.js";

type Participation = "waiting" | "active" | "detached";
export interface Attachment {
  readonly state: Source<Participation>;
  detach(): void;
}
export type Status =
  | { state: "pending" | "current" | "disposed" }
  | { state: "stale"; cause: unknown };
export interface View {
  readonly status: Source<Status>;
  readonly frame: Source<Sample>;
  attach(behavior: Behavior): Attachment;
  dispose(): void;
}

interface Binding extends Attachment {
  recipe: Behavior;
  activate(physics: Mechanics): void;
  deactivate(): void;
}

function snapshot(
  seconds: number,
  awake: boolean,
  drawings: ReadonlyMap<Control, Drawing>,
): Sample {
  return { seconds, awake, pose: (control) => drawings.get(control)?.pose };
}

// [LAW:decomposition] The simulation only sees committed slots. Each
// presenter publishes its own hit map when that presentation succeeds.
export function mount(
  host: LayoutHost,
  order: Input<readonly Control[]>,
  options: { clock?: AnimationClock } = {},
): View {
  const clock = options.clock ?? host.clock;
  const now = () => clock.performance.now();
  const timeline = new Timeline();
  const status = state<Status>({ state: "pending" });
  const frame = state(snapshot(0, false, new Map()));
  const row = source(order);
  const bindings = new Set<Binding>();
  const members = new Map<Control, Dispose>();
  const images = new Map<Control, ControlContent>();
  let physics: Mechanics | undefined;
  let fit: Fit | undefined;
  let disposed = false;
  let stale = false;
  let retry = false;
  let wake: Dispose | undefined;
  let due = Infinity;
  let hand: { owner: Control; release: Dispose } | undefined;

  function catchUp(at: number) {
    if (physics) timeline.advance(at, () => physics!.step());
  }
  function disturb(at: number) {
    physics!.wake();
    timeline.wake(at);
  }

  function schedule(at: number) {
    if (disposed) return;
    const next =
      timeline.awake || retry
        ? at
        : stale
          ? Infinity
          : (fit?.validUntil ?? Infinity) * 1000;
    if (wake && (next === due || (due <= at && next === at))) return;
    wake?.();
    wake = undefined;
    due = next;
    if (!Number.isFinite(next)) return;
    wake = scheduleAnimation(clock, next - at, () => {
      wake = undefined;
      const time = now();
      catchUp(time);
      const recovering = retry;
      retry = false;
      if (
        recovering ||
        (!stale && time >= (fit?.validUntil ?? Infinity) * 1000)
      )
        fitAndPresent(time, !recovering);
      else publish(false);
      schedule(time);
    });
  }

  // [LAW:no-ambient-temporal-coupling] An impulse arrives at a boundary
  // before the next edit can detach its relationship or retire its body.
  function change(apply: Dispose) {
    if (disposed || !physics) return;
    const at = now();
    catchUp(at);
    apply();
    disturb(at);
    schedule(at);
  }

  function grab(
    control: Control,
    local: Point,
    point: Point,
  ): Hand | undefined {
    const site = physics?.parts.get(control);
    if (!site?.draggable || !site.visible || site.exiting || stale) return;
    hand?.release();
    let target = point;
    const at = now();
    catchUp(at);
    const remove = site.hold(local, () => target);
    const grip = {
      owner: control,
      release() {
        if (hand !== grip) return;
        hand = undefined;
        change(remove);
      },
      move(next: Point) {
        if (hand === grip)
          change(() => {
            target = next;
          });
      },
    };
    hand = grip;
    disturb(at);
    schedule(at);
    return grip;
  }

  function failed(cause: unknown, canRetry: boolean) {
    stale = true;
    retry = canRetry;
    presenter.cancel();
    hand?.release();
    status.set({ state: "stale", cause });
  }

  function publish(commit: boolean) {
    if (!physics || !fit || disposed) return;
    const drawings = new Map<Control, Drawing>();
    for (const [control, content] of images) {
      const part = physics.parts.get(control);
      if (!part) {
        images.delete(control);
        continue;
      }
      const pose = {
        ...part.state(),
        support: metres(part.slot.center),
        visible: part.visible,
        exiting: part.exiting > 0,
      };
      drawings.set(control, {
        content,
        slot: part.slot,
        pose,
        aperture: aperture(part),
      });
    }
    const sample = snapshot(physics.seconds, timeline.awake, drawings);
    if (!stale || commit) {
      try {
        presenter.present({ drawings, fit });
        stale = false;
        retry = false;
        if (status.read.get().state !== "current")
          status.set({ state: "current" });
      } catch (cause) {
        failed(cause, !stale);
      }
    }
    frame.set(sample);
  }

  function fitAndPresent(at: number, canRetry: boolean) {
    if (!physics || disposed) return;
    const entries: Entry[] = [];
    const active = new Set<Control>();
    let next: Fit;
    try {
      for (const control of row.get()) {
        if (active.has(control))
          throw Error("Duplicate placement in one layout");
        active.add(control);
        entries.push({ control, content: control.content.get() });
      }
      next = presenter.fit(entries, at / 1000);
      for (const entry of entries)
        if (!next.slots.has(entry.control)) throw Error("Missing layout entry");
    } catch (cause) {
      failed(cause, canRetry);
      return;
    }

    // [LAW:one-source-of-truth] Membership is independent of visibility.
    // Detach from the old body while it still exists, before reconciling.
    if (hand && !next.slots.get(hand.owner)) hand.release();
    for (const binding of bindings)
      if (binding.recipe.controls.some((c) => !active.has(c)))
        binding.deactivate();
    for (const [control, stop] of members)
      if (!active.has(control)) {
        stop();
        members.delete(control);
      }
    for (const { control, content } of entries) {
      if (!members.has(control))
        members.set(control, control.content.subscribe(invalidate));
      // Rebuild active paint order from the same row as the fit. Keep
      // retired drawings underneath it until their exits complete.
      images.delete(control);
      images.set(control, content);
    }
    fit = next;
    if (physics.fit(next.slots)) disturb(at);
    for (const binding of bindings) binding.activate(physics);
    publish(true);
  }

  function invalidate() {
    if (!physics || disposed) return;
    const at = now();
    catchUp(at);
    fitAndPresent(at, true);
    schedule(at);
  }
  const presenter: Presenter = host.connect({ grab, invalidate });
  const unsubscribe = row.subscribe(invalidate);
  const visibility = () => {
    wake?.();
    wake = undefined;
    invalidate();
  };
  const doc = clock.document;
  doc.addEventListener?.("visibilitychange", visibility);

  function attach(recipe: Behavior): Attachment {
    if (disposed) throw Error("The view has been disposed");
    const participation = state<Participation>("waiting");
    let stop: Dispose | undefined;
    const handle: Binding = {
      recipe,
      state: participation.read,
      activate(world) {
        if (stop) return;
        const sites = recipe.controls
          .map((c) => world.parts.get(c))
          .filter((p): p is Part => p !== undefined && !p.exiting);
        if (sites.length !== recipe.controls.length) return;
        stop = recipe[bind](sites, change);
        participation.set("active");
        disturb(now());
      },
      deactivate() {
        if (!stop) return;
        stop();
        stop = undefined;
        participation.set("waiting");
      },
      detach() {
        if (!bindings.delete(handle)) return;
        if (stop) {
          if (disposed) stop();
          else change(stop);
        }
        stop = undefined;
        if (hand && !physics?.parts.get(hand.owner)?.draggable) hand.release();
        participation.end("detached");
      },
    };
    bindings.add(handle);
    if (physics) {
      const at = now();
      catchUp(at);
      handle.activate(physics);
      schedule(at);
    }
    return handle;
  }

  // [LAW:effects-at-boundaries] Disposing a pending view cannot allocate
  // a world later. A failed load is observable through the same status.
  initialize()
    .then(() => {
      if (disposed) return;
      physics = new Mechanics();
      invalidate();
    })
    .catch((cause: unknown) => {
      if (!disposed) failed(cause, false);
    });

  return {
    status: status.read,
    frame: frame.read,
    attach,
    dispose() {
      if (disposed) return;
      disposed = true;
      wake?.();
      doc.removeEventListener?.("visibilitychange", visibility);
      unsubscribe();
      for (const stop of members.values()) stop();
      presenter.dispose();
      for (const binding of bindings) binding.detach();
      physics?.dispose();
      images.clear();
      members.clear();
      physics = undefined;
      frame.end(snapshot(0, false, new Map()));
      status.end({ state: "disposed" });
    },
  };
}
