import { MotionError, type Piece } from "./contract.js";
import type { SharedDevice } from "./device.js";
import { Drawing } from "./drawing.js";
import type { Placement } from "./layout.js";

interface Submission<K> {
  w: number;
  h: number;
  drawing: Drawing<K>;
  placement: Placement<K>;
}

interface Press {
  pointer: number;
  index: number;
  cell: number;
  generation: number;
}

export class Surface<K> {
  private readonly output: CanvasRenderingContext2D;
  private drawing: Drawing<K> | null = null;
  private accepted: Submission<K> | null = null;
  private press: Press | null = null;

  constructor(
    private readonly root: HTMLElement,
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
    if (!sample || sample.placement.generation === null) return null;
    const hit = sample.drawing.hit(x, y);
    if (!hit) return null;
    const region = sample.placement.actionAt(hit.u, hit.v);
    return (
      region && {
        index: hit.index,
        generation: sample.placement.generation,
        ...region,
      }
    );
  }

  private readonly down = (event: PointerEvent) => {
    if (event.button !== 0 || !event.isPrimary) return;
    const hit = this.hit(event);
    if (!hit) return;
    this.output.canvas.setPointerCapture(event.pointerId);
    this.press = {
      pointer: event.pointerId,
      index: hit.index,
      cell: hit.cell,
      generation: hit.generation,
    };
  };

  private readonly up = (event: PointerEvent) => {
    const press = this.press;
    if (event.pointerId !== press?.pointer) return;
    this.press = null;
    const hit = this.hit(event);
    if (
      hit &&
      hit.index === press.index &&
      hit.cell === press.cell &&
      hit.generation === press.generation
    )
      hit.activate();
  };

  private readonly cancel = (event: PointerEvent) => {
    if (this.press?.pointer === event.pointerId) this.press = null;
  };

  withdraw() {
    this.accepted = null;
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
    this.drawing?.dispose();
    this.drawing = null;
  }

  submit(placement: Placement<K>, pieces: ReadonlyArray<Piece<K>>) {
    const { renderer } = this.device;
    const { clientWidth: width, clientHeight: height } = this.root;
    const view = this.root.ownerDocument.defaultView;
    if (!view) throw new MotionError("The motion root lost its window");
    const scale = view.devicePixelRatio;
    const w = Math.round(width * scale),
      h = Math.round(height * scale);
    if (!w || !h) throw new MotionError("The presentation surface has no area");
    if (
      placement.ink.width > renderer.capabilities.maxTextureSize ||
      placement.ink.height > renderer.capabilities.maxTextureSize
    )
      throw new MotionError("The requested surface exceeds the device limits");
    this.device.viewport(w, h);
    if (this.drawing?.count !== pieces.length) {
      const next = new Drawing<K>(placement.ink, pieces.length);
      this.drawing?.dispose();
      this.drawing = next;
    }
    const drawing = this.drawing;
    drawing.render(renderer, placement.ink, pieces, width, height);
    // Three can return successfully while a loss event is still queued.
    const loss = this.device.loss;
    if (loss) throw loss;
    return { w, h, placement, drawing };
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
