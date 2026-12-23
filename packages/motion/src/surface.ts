import { MotionError, type Vec } from "./contract.js";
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

export type PickGrip<K> = (
  key: K,
  portion: number,
  u: number,
  v: number,
) => Drag | undefined;

interface Press<K> {
  pointer: number;
  key: K;
  portion: number;
  start: Vec;
  action?: { row: number; cell: number; binding: Binding };
  grip?: Drag;
  dragging: boolean;
}

const dragThresholdPx = 3;

export class Surface<K> {
  private readonly output: CanvasRenderingContext2D;
  private readonly drawing = new Drawing<K>();
  private accepted: Fit<K> | null = null;
  private extent: Vec = [0, 0];
  private press: Press<K> | null = null;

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
    canvas.addEventListener("pointerdown", this.down);
    canvas.addEventListener("pointermove", this.move);
    canvas.addEventListener("pointerup", this.up);
    canvas.addEventListener("lostpointercapture", this.cancel);
    canvas.addEventListener("pointercancel", this.cancel);
    root.appendChild(canvas);
  }

  private position(event: PointerEvent): Vec | null {
    const rect = this.output.canvas.getBoundingClientRect();
    if (!rect.width || !rect.height || this.device.loss) return null;
    return [
      (event.clientX - rect.left) / rect.width,
      (event.clientY - rect.top) / rect.height,
    ];
  }

  private hit(event: PointerEvent) {
    const fit = this.accepted;
    if (!fit || fit.kind === "retired") return null;
    const point = this.position(event);
    if (!point) return null;
    const [x, y] = point;
    if (x < 0 || x >= 1 || y < 0 || y >= 1) return null;
    // [LAW:one-source-of-truth] The frontmost material occludes everything behind it, including when
    // it is a separator, a retiring support or a display-only cell.
    const hit = this.drawing.hit(x, y);
    if (!hit) return null;
    const input = fit.inputs.get(hit.key);
    const region = input?.actionAt(hit.u, hit.v);
    return {
      ...hit,
      action:
        input && region ? { binding: input.binding, ...region } : undefined,
    };
  }

  private readonly down = (event: PointerEvent) => {
    if (event.button !== 0 || !event.isPrimary || this.press) return;
    const hit = this.hit(event);
    if (!hit) return;
    const { key, portion, u, v, action } = hit;
    const grip = this.pick(key, portion, u, v);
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
    this.press = {
      pointer: event.pointerId,
      key,
      portion,
      grip,
      action: action && {
        row: action.row,
        cell: action.cell,
        binding: action.binding,
      },
      start: [event.clientX, event.clientY],
      dragging: false,
    };
  };

  private moved(press: Press<K>, event: PointerEvent) {
    const [x, y] = press.start;
    return Math.hypot(event.clientX - x, event.clientY - y) >= dragThresholdPx;
  }

  private readonly move = (event: PointerEvent) => {
    const press = this.press;
    if (!press?.grip || event.pointerId !== press.pointer) return;
    if (!press.dragging && !this.moved(press, event)) return;
    // [LAW:one-source-of-truth] Use the last displayed camera even while a
    // refit has withdrawn new hits. Capture extends beyond its rectangle.
    const point = this.position(event);
    if (!point || !press.grip.valid) return this.cancelPress();
    press.dragging = true;
    press.grip.move([
      (point[0] * this.extent[0]) / pixelsPerMetre,
      (point[1] * this.extent[1]) / pixelsPerMetre,
    ]);
  };

  private readonly up = (event: PointerEvent) => {
    const press = this.press;
    if (event.pointerId !== press?.pointer) return;
    this.cancelPress();
    if (
      !press.action ||
      press.dragging ||
      (press.grip && this.moved(press, event))
    )
      return;
    const hit = this.hit(event);
    if (
      hit?.action &&
      hit.action.binding === press.action.binding &&
      hit.portion === press.portion &&
      hit.action.row === press.action.row &&
      hit.action.cell === press.action.cell
    )
      hit.action.activate();
  };

  private readonly cancel = (event: PointerEvent) => {
    if (this.press?.pointer === event.pointerId) this.cancelPress();
  };

  withdraw() {
    this.accepted = null;
  }

  refit(next: Fit<K>) {
    this.withdraw();
    const press = this.press;
    if (!press) return;
    if (
      next.kind === "retired" ||
      next.members.get(press.key)?.status !== "fitted"
    )
      return this.cancelPress();
    // [LAW:decomposition] A change of action invalidates the click. A
    // surviving piece can still be held through the same change of label.
    if (next.inputs.get(press.key)?.binding !== press.action?.binding) {
      if (!press.grip) return this.cancelPress();
      press.action = undefined;
    }
    this.recheckGrip();
  }

  recheckGrip() {
    if (this.press?.grip && !this.press.grip.valid) this.cancelPress();
  }

  reconnect() {
    this.withdraw();
    // The current pointer may continue to pull, never to activate a
    // control it pressed in a different physical history.
    if (this.press?.dragging && this.press.grip?.valid)
      this.press.action = undefined;
    else this.cancelPress();
  }

  private detachPress() {
    if (!this.press) return;
    const { pointer, grip } = this.press;
    this.press = null;
    const { canvas } = this.output;
    canvas.ownerDocument.defaultView?.removeEventListener(
      "blur",
      this.cancelPress,
    );
    if (canvas.hasPointerCapture(pointer))
      canvas.releasePointerCapture(pointer);
    return grip;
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
  ): Submission<K> | null {
    const { renderer } = this.device;
    if (fit.kind === "retired" || (!fit.members.size && !materials.length))
      return null;
    const area = box(this.root);
    if (!area) throw new MotionError("The presentation surface has no area");
    const { width, height, scale } = area;
    const w = Math.round(width * scale),
      h = Math.round(height * scale);
    if (!w || !h) throw new MotionError("The presentation surface has no area");
    if (!materials.length) return null;
    const limit = renderer.capabilities.maxTextureSize;
    if (
      materials.some(
        ({ sheet }) => sheet.ink.width > limit || sheet.ink.height > limit,
      )
    )
      throw new MotionError("The requested surface exceeds the device limits");
    this.device.viewport(w, h);
    const extent: Vec = [width / zoom, height / zoom];
    this.drawing.render(renderer, materials, ...extent);
    // Three can return successfully while a loss event is still queued.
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
    canvas.style.display = "block";
    this.root.setAttribute("data-motion-presented", "");
  }

  dispose() {
    this.clear();
    const { canvas } = this.output;
    canvas.removeEventListener("pointerdown", this.down);
    canvas.removeEventListener("pointermove", this.move);
    canvas.removeEventListener("pointerup", this.up);
    canvas.removeEventListener("lostpointercapture", this.cancel);
    canvas.removeEventListener("pointercancel", this.cancel);
    canvas.remove();
  }
}
