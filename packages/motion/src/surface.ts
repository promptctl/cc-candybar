import { MotionError, type ParticleBatch, type Vec } from "./contract.js";
import type { MaterialPoint } from "./geometry.js";
import { pixelsPerMetre } from "./layout.js";
import { box } from "./measure.js";
import type { SharedDevice } from "./device.js";
import { Drawing, type Image } from "./drawing.js";
import type { Binding, Fit } from "./admission.js";

interface Submission<K> {
  w: number;
  h: number;
  fit: Fit<K>;
  extent: Vec;
}

interface Drag {
  readonly valid: boolean;
  move(target: Vec): void;
  release(reason: "input" | "hidden"): void;
}

export type PickGrip<K> = (point: MaterialPoint<K>) => Drag | undefined;

interface HitAction {
  readonly pieceId: number;
  readonly row: number;
  readonly cell: number;
  readonly binding: Binding;
}

// [LAW:types-are-the-program] Encode the pointer gesture lifecycle as three
// mutually exclusive states so an actionless/gripless press, a gripless drag,
// and a drag retaining a pending click action are unrepresentable.
type Gesture<K> = { readonly pointer: number; readonly key: K } & (
  | { readonly kind: "click"; readonly action: HitAction }
  | {
      readonly kind: "press";
      readonly start: Vec;
      readonly grip: Drag;
      readonly action?: HitAction;
    }
  | { readonly kind: "drag"; readonly grip: Drag }
);

const dragThresholdPx = 3;

export class Surface<K> {
  private readonly output: CanvasRenderingContext2D;
  private readonly drawing = new Drawing<K>();
  private readonly events = new AbortController();
  private accepted: Fit<K> | null = null;
  private extent: Vec = [0, 0];
  private gesture: Gesture<K> | null = null;

  constructor(
    readonly root: HTMLElement,
    private readonly device: SharedDevice,
    private readonly pick: PickGrip<K>,
  ) {
    // [LAW:single-enforcer] The live surface reserves the root even before
    // the first frame. Disposing that surface releases the reservation.
    if (root.querySelector(":scope > canvas[data-motion-view]"))
      throw new MotionError("This root already has a motion view");
    const canvas = root.ownerDocument.createElement("canvas");
    const output = canvas.getContext("2d");
    if (!output)
      throw new MotionError("Cannot create the presentation surface");
    this.output = output;
    canvas.setAttribute("aria-hidden", "true");
    canvas.setAttribute("data-motion-view", "");
    canvas.style.cssText = "position:absolute;inset:0;width:100%;height:100%";
    // Host styles such as canvas { display:block } override [hidden].
    canvas.style.display = "none";
    const opts = { signal: this.events.signal };
    canvas.addEventListener("pointerdown", this.down, opts);
    canvas.addEventListener("pointermove", this.move, opts);
    canvas.addEventListener("pointerup", this.up, opts);
    canvas.addEventListener("lostpointercapture", this.cancel, opts);
    canvas.addEventListener("pointercancel", this.cancel, opts);
    root.appendChild(canvas);
  }

  private position(
    event: Pick<PointerEvent, "clientX" | "clientY">,
  ): Vec | null {
    const rect = this.output.canvas.getBoundingClientRect();
    if (!rect.width || !rect.height || this.device.loss) return null;
    return [
      (event.clientX - rect.left) / rect.width,
      (event.clientY - rect.top) / rect.height,
    ];
  }

  hit(clientX: number, clientY: number) {
    const fit = this.accepted;
    if (!fit || fit.kind === "retired") return null;
    const point = this.position({ clientX, clientY });
    if (!point) return null;
    const [x, y] = point;
    if (x < 0 || x >= 1 || y < 0 || y >= 1) return null;
    // [LAW:one-source-of-truth] The frontmost material occludes everything behind it, including when
    // it is a separator, a retiring support, loose fracture debris or a display-only cell.
    return this.drawing.hit(x, y);
  }

  private gestureHit(event: PointerEvent) {
    const hit = this.hit(event.clientX, event.clientY);
    const fit = this.accepted;
    if (!hit || !fit || fit.kind === "retired") return null;
    const input = hit.interactive ? fit.inputs.get(hit.key) : undefined;
    const region = input?.actionAt(hit);
    const action: HitAction | undefined =
      input && region
        ? {
            pieceId: hit.pieceId,
            binding: input.binding,
            row: region.row,
            cell: region.cell,
          }
        : undefined;
    return { point: hit, action, activate: region?.activate };
  }

  private readonly down = (event: PointerEvent) => {
    if (event.button !== 0 || !event.isPrimary || this.gesture) return;
    const hit = this.gestureHit(event);
    if (!hit) return;
    const grip = this.pick(hit.point);
    const { action } = hit;
    if (!grip && !action) return;
    // [LAW:no-ambient-temporal-coupling] Keep focus until the press commits. Letting
    // the canvas take focus here can refit a button between down and up.
    event.preventDefault();
    const { canvas } = this.output;
    canvas.setPointerCapture(event.pointerId);
    canvas.ownerDocument.defaultView?.addEventListener(
      "blur",
      this.cancelPress,
    );
    const pointer = event.pointerId,
      key = hit.point.key;
    this.gesture = grip
      ? {
          kind: "press",
          pointer,
          key,
          start: [event.clientX, event.clientY],
          grip,
          action,
        }
      : { kind: "click", pointer, key, action: action! };
  };

  private moved([x, y]: Vec, event: PointerEvent) {
    return Math.hypot(event.clientX - x, event.clientY - y) >= dragThresholdPx;
  }

  private readonly move = (event: PointerEvent) => {
    const g = this.gesture;
    if (!g || g.kind === "click" || event.pointerId !== g.pointer) return;
    if (g.kind === "press" && !this.moved(g.start, event)) return;
    // [LAW:one-source-of-truth] Use the last displayed camera even while a
    // refit has withdrawn new hits. Capture extends beyond its rectangle.
    const point = this.position(event);
    if (!point || !g.grip.valid) return this.cancelPress();
    if (g.kind === "press")
      this.gesture = {
        kind: "drag",
        pointer: g.pointer,
        key: g.key,
        grip: g.grip,
      };
    g.grip.move([
      (point[0] * this.extent[0]) / pixelsPerMetre,
      (point[1] * this.extent[1]) / pixelsPerMetre,
    ]);
  };

  private readonly up = (event: PointerEvent) => {
    const g = this.gesture;
    if (event.pointerId !== g?.pointer) return;
    this.cancelPress();
    if (g.kind === "drag" || !g.action) return;
    if (g.kind === "press" && this.moved(g.start, event)) return;
    const hit = this.gestureHit(event);
    if (
      hit?.activate &&
      hit.action?.pieceId === g.action.pieceId &&
      hit.action.binding === g.action.binding &&
      hit.action.row === g.action.row &&
      hit.action.cell === g.action.cell
    )
      hit.activate();
  };

  private readonly cancel = (event: PointerEvent) => {
    if (this.gesture?.pointer === event.pointerId) this.cancelPress();
  };

  withdraw() {
    this.accepted = null;
  }

  refit(next: Fit<K>) {
    this.withdraw();
    const g = this.gesture;
    if (!g) return;
    if (next.kind === "retired" || next.members.get(g.key)?.status !== "fitted")
      return this.cancelPress();
    // [LAW:decomposition] A change of action invalidates the click. A
    // surviving piece can still be held through the same change of label.
    if (
      g.kind !== "drag" &&
      g.action &&
      next.inputs.get(g.key)?.binding !== g.action.binding
    ) {
      if (g.kind === "click") return this.cancelPress();
      this.gesture = { ...g, action: undefined };
    }
    this.recheckGrip();
  }

  recheckGrip() {
    if (
      this.gesture &&
      this.gesture.kind !== "click" &&
      !this.gesture.grip.valid
    )
      this.cancelPress();
  }

  reconnect() {
    this.withdraw();
    if (this.gesture?.kind === "drag" && this.gesture.grip.valid) return;
    this.cancelPress();
  }

  private detachPress() {
    const g = this.gesture;
    if (!g) return;
    this.gesture = null;
    const { canvas } = this.output;
    canvas.ownerDocument.defaultView?.removeEventListener(
      "blur",
      this.cancelPress,
    );
    if (canvas.hasPointerCapture(g.pointer))
      canvas.releasePointerCapture(g.pointer);
    return g.kind === "click" ? undefined : g.grip;
  }

  readonly cancelPress = () => this.detachPress()?.release("input");

  hide() {
    this.withdraw();
    this.detachPress()?.release("hidden");
    this.output.canvas.style.display = "none";
    this.root.removeAttribute("data-motion-presented");
  }

  clear() {
    this.hide();
    this.drawing.dispose();
  }

  submit(
    fit: Fit<K>,
    materials: ReadonlyArray<Image<K>>,
    zoom: number,
    particles: readonly ParticleBatch[],
  ): Submission<K> | null {
    const { renderer } = this.device;
    const empty =
      !materials.length && !particles.some((b) => b.positions.length);
    if (empty && (fit.kind === "retired" || !fit.members.size)) return null;
    const area = box(this.root);
    const w = area ? Math.round(area.width * area.scale) : 0,
      h = area ? Math.round(area.height * area.scale) : 0;
    if (!area || !w || !h)
      throw new MotionError("The presentation surface has no area");
    if (empty) return null;
    const limit = renderer.capabilities.maxTextureSize;
    if (
      materials.some(
        ({ sheet }) => sheet.ink.width > limit || sheet.ink.height > limit,
      )
    )
      throw new MotionError("The requested surface exceeds the device limits");
    this.device.viewport(w, h);
    const extent: Vec = [area.width / zoom, area.height / zoom];
    this.drawing.render(renderer, materials, ...extent, zoom, particles);
    const loss = this.device.loss;
    if (loss) throw loss;
    return { w, h, fit, extent };
  }

  commit(sample: Submission<K>) {
    const { w, h } = sample;
    const source = this.device.canvas;
    const { canvas } = this.output;
    if (canvas.width !== w) canvas.width = w;
    if (canvas.height !== h) canvas.height = h;
    this.output.globalCompositeOperation = "copy";
    this.output.drawImage(source, 0, 0, w, h, 0, 0, w, h);
    this.extent = sample.extent;
    this.accepted = sample.fit;
    if (canvas.style.display !== "block") canvas.style.display = "block";
    if (!this.root.hasAttribute("data-motion-presented"))
      this.root.setAttribute("data-motion-presented", "");
  }

  dispose() {
    this.clear();
    this.events.abort();
    this.output.canvas.remove();
  }
}
