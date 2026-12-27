import type { Fit } from "./admission.js";
import {
  MotionError,
  failure,
  signal,
  type Frame,
  type Presentation,
  type Reading,
} from "./contract.js";
import type { SharedDevice } from "./device.js";
import type { Image } from "./drawing.js";
import { Surface, type PickGrip } from "./surface.js";

export interface Sample<K> {
  fit: Fit<K>;
  materials: ReadonlyArray<Image<K>>;
  frame: Omit<Frame<K>, "submissionMs" | "copyMs">;
  activity: "running" | "idle";
}

function previous<K>(shown: Presentation<K>) {
  switch (shown.state) {
    case "current":
      return shown.frame;
    case "stale":
    case "pending":
      return shown.previous;
    case "disposed":
    case "failed":
      return null;
  }
}

export function magnification(value: number) {
  if (!Number.isFinite(value) || value <= 0)
    throw new MotionError("Camera zoom must be finite and positive");
  return value;
}

// [LAW:decomposition] A view owns the last image this particular user could
// act on. A failed display cannot withdraw a peer's valid frame.
export class Viewport<K> {
  readonly hit = (clientX: number, clientY: number) =>
    this.surface.hit(clientX, clientY);
  private readonly image = signal<Presentation<K>>({
    state: "pending",
    previous: null,
  });
  readonly presentation: Reading<Presentation<K>> = {
    get: this.image.get,
    subscribe: this.image.subscribe,
  };
  private readonly surface: Surface<K>;
  private scale: number;
  constructor(
    readonly root: HTMLElement,
    private readonly device: SharedDevice,
    pick: PickGrip<K>,
    scale = 1,
  ) {
    this.scale = magnification(scale);
    this.surface = new Surface(root, device, pick);
  }

  recheckGrip() {
    this.surface.recheckGrip();
  }

  cancelPress() {
    this.surface.cancelPress();
  }

  reconnect() {
    this.surface.reconnect();
  }

  zoom(value: number) {
    this.scale = magnification(value);
  }

  private fault(revision: number | null, error: MotionError) {
    this.device.report({ kind: "fault", root: this.root, revision, error });
  }

  private show(image: Presentation<K>, revision: number | null) {
    try {
      this.image.set(image);
    } catch (cause) {
      this.fault(revision, failure("Presentation observer failed", cause));
    }
  }

  pending(fit: Fit<K>) {
    this.surface.refit(fit);
    const old = this.image.get();
    if (
      old.state === "pending" ||
      (old.state === "stale" && old.error === this.device.loss)
    )
      return;
    this.show({ state: "pending", previous: previous(old) }, fit.revision);
  }

  stale(revision: number, error: MotionError) {
    const old = this.image.get();
    if (old.state === "stale" && old.error === error) return;
    // [LAW:no-ambient-temporal-coupling] Release Three's disposal listeners
    // while the old context is lost. They retain handles from that context
    // which cannot be deleted by the restored device.
    if (error === this.device.loss) this.surface.clear();
    else this.surface.hide();
    this.show({ state: "stale", previous: previous(old), error }, revision);
    this.fault(revision, error);
  }

  reject(revision: number | null, error: MotionError) {
    this.surface.clear();
    this.show({ state: "failed", revision, error }, revision);
  }

  // [LAW:single-enforcer] Always copy a submission and accept its hits
  // before letting the next camera borrow the shared device.
  paint({ fit, materials, frame, activity }: Sample<K>, live: () => boolean) {
    const { measure } = this.device;
    const { revision } = fit;
    const skipped = (error?: MotionError) =>
      this.device.report({
        kind: "skipped",
        root: this.root,
        revision,
        reason: "Superseded during drawing",
        error,
      });
    let displayed: Frame<K>;
    try {
      const start = measure.now();
      this.surface.withdraw();
      const area = this.surface.submit(
        fit,
        materials,
        this.scale,
        frame.particles,
      );
      const submitted = measure.now();
      if (!live()) {
        skipped();
        return;
      }
      if (area) this.surface.commit(area);
      else this.surface.clear();
      displayed = {
        ...frame,
        submissionMs: submitted - start,
        copyMs: measure.now() - submitted,
      };
    } catch (cause) {
      const error =
        this.device.loss ?? failure("Cannot draw the motion sample", cause);
      if (live()) this.stale(revision, error);
      else this.fault(revision, error);
      return;
    }
    this.show({ state: "current", frame: displayed, activity }, revision);
  }

  dispose() {
    this.surface.dispose();
    this.show({ state: "disposed" }, null);
  }
}
