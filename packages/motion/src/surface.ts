import { MotionError } from "./contract.js";
import { box } from "./measure.js";
import type { SharedDevice } from "./device.js";
import { Drawing, type Image } from "./drawing.js";
import type { Binding, Fit } from "./admission.js";

interface Submission<K> {
  w: number;
  h: number;
  fit: Fit<K>;
}

interface Press<K> {
  pointer: number;
  key: K;
  portion: number;
  row: number;
  cell: number;
  binding: Binding;
}

export class Surface<K> {
  private readonly output: CanvasRenderingContext2D;
  private readonly drawing = new Drawing<K>();
  private accepted: Submission<K> | null = null;
  private press: Press<K> | null = null;

  constructor(
    readonly root: HTMLElement,
    private readonly device: SharedDevice,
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
    canvas.addEventListener("pointerup", this.up);
    canvas.addEventListener("lostpointercapture", this.cancel);
    canvas.addEventListener("pointercancel", this.cancel);
    root.appendChild(canvas);
  }

  private hit(event: PointerEvent) {
    const rect = this.output.canvas.getBoundingClientRect();
    const x = (event.clientX - rect.left) / rect.width;
    const y = (event.clientY - rect.top) / rect.height;
    if (!(x >= 0 && x < 1 && y >= 0 && y < 1) || this.device.loss) return null;
    const sample = this.accepted;
    if (!sample) return null;
    // [LAW:one-source-of-truth] The frontmost material occludes everything behind it, including when
    // it is a separator, a retiring support or a display-only cell.
    const hit = this.drawing.hit(x, y);
    if (!hit) return null;
    const { key, portion, u, v } = hit;
    if (sample.fit.kind === "retired") return null;
    const input = sample.fit.inputs.get(key);
    if (!input) return null;
    const region = input.actionAt(u, v);
    return region && { key, portion, binding: input.binding, ...region };
  }

  private readonly down = (event: PointerEvent) => {
    if (event.button !== 0 || !event.isPrimary) return;
    const hit = this.hit(event);
    if (!hit) return;
    // [LAW:no-ambient-temporal-coupling] Keep focus until the press commits. Letting
    // the canvas take focus here can refit a button between down and up.
    event.preventDefault();
    this.output.canvas.setPointerCapture(event.pointerId);
    this.press = {
      pointer: event.pointerId,
      key: hit.key,
      portion: hit.portion,
      row: hit.row,
      cell: hit.cell,
      binding: hit.binding,
    };
  };

  private readonly up = (event: PointerEvent) => {
    const press = this.press;
    if (event.pointerId !== press?.pointer) return;
    this.press = null;
    const hit = this.hit(event);
    if (
      hit &&
      hit.binding === press.binding &&
      hit.portion === press.portion &&
      hit.row === press.row &&
      hit.cell === press.cell
    )
      hit.activate();
  };

  private readonly cancel = (event: PointerEvent) => {
    if (this.press?.pointer === event.pointerId) this.press = null;
  };

  withdraw() {
    this.accepted = null;
  }

  refit(next: Fit<K>) {
    this.withdraw();
    if (
      this.press &&
      (next.kind === "retired" ||
        next.inputs.get(this.press.key)?.binding !== this.press.binding)
    )
      this.cancelPress();
  }

  cancelPress() {
    if (!this.press) return;
    const { pointer } = this.press;
    this.press = null;
    const { canvas } = this.output;
    if (canvas.hasPointerCapture(pointer))
      canvas.releasePointerCapture(pointer);
  }

  hide() {
    this.withdraw();
    this.cancelPress();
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
    this.drawing.render(renderer, materials, width / zoom, height / zoom);
    // Three can return successfully while a loss event is still queued.
    const loss = this.device.loss;
    if (loss) throw loss;
    return { w, h, fit };
  }

  commit(sample: Submission<K>) {
    const { w, h } = sample;
    const source = this.device.canvas;
    const { canvas } = this.output;
    if (canvas.width !== w) canvas.width = w;
    if (canvas.height !== h) canvas.height = h;
    this.output.globalCompositeOperation = "copy";
    this.output.drawImage(source, 0, 0, w, h, 0, 0, w, h);
    this.accepted = sample;
    canvas.style.display = "block";
    this.root.setAttribute("data-motion-presented", "");
  }

  dispose() {
    this.clear();
    const { canvas } = this.output;
    canvas.removeEventListener("pointerdown", this.down);
    canvas.removeEventListener("pointerup", this.up);
    canvas.removeEventListener("lostpointercapture", this.cancel);
    canvas.removeEventListener("pointercancel", this.cancel);
    canvas.remove();
  }
}
