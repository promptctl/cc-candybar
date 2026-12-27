import { WebGLRenderer } from "three";
import { MotionError, failure, runAll } from "./contract.js";
import { deviceBrand, type Device, type Report } from "./browser.js";

interface Client {
  lost(error: MotionError): void;
  restored(): void;
}

// [LAW:single-enforcer] One renderer per device. Closing seals admission
// immediately, but the last mounted view still owns its lease.
export class SharedDevice implements Device {
  readonly [deviceBrand] = true;
  readonly canvas: HTMLCanvasElement;
  private readonly clients = new Set<Client>();
  private closing = false;
  private outage: MotionError | null = null;

  constructor(
    readonly renderer: WebGLRenderer,
    private readonly sink: (event: Report) => void,
    readonly measure: Pick<Performance, "now">,
  ) {
    this.canvas = renderer.domElement;
    // Opaque layers carry distinct per-piece depth. Sorting their centres
    // would rebuild a bounding sphere over every triangle on each frame.
    renderer.sortObjects = false;
    renderer.shadowMap.enabled = true;
    this.canvas.addEventListener("webglcontextlost", this.onLoss);
    this.canvas.addEventListener("webglcontextrestored", this.onRestore);
    renderer.debug.onShaderError = (gl, program) => {
      throw new MotionError(
        `Motion shader failed: ${gl.getProgramInfoLog(program)}`,
      );
    };
  }

  report(event: Report) {
    try {
      this.sink(event);
    } catch (cause) {
      // [LAW:composability] A broken host reporter cannot reject an
      // accepted fit. Surface its exception through the browser instead.
      globalThis.reportError(cause);
    }
  }

  // [LAW:one-source-of-truth] A draw can observe an outage before the loss
  // event arrives. Every view sees the same incident until restoration.
  get loss() {
    if (!this.outage && this.renderer.getContext().isContextLost())
      this.outage = new MotionError("Lost the graphics context");
    return this.outage;
  }

  private readonly onLoss = () => {
    const error = this.loss;
    if (error)
      runAll([...this.clients].map((client) => () => client.lost(error)));
  };

  private readonly onRestore = () => {
    this.outage = null;
    runAll([...this.clients].map((client) => () => client.restored()));
  };

  // [LAW:composability] The shared buffer grows to fit its largest view.
  // Alternating a bar and a panel changes the viewport, not the allocation.
  viewport(width: number, height: number) {
    const { renderer, canvas } = this;
    const loss = this.loss;
    if (loss) throw loss;
    const { width: oldWidth, height: oldHeight } = canvas;
    if (width > oldWidth || height > oldHeight) {
      const gl = renderer.getContext();
      const viewport: Int32Array = gl.getParameter(gl.MAX_VIEWPORT_DIMS);
      const max: number = gl.getParameter(gl.MAX_RENDERBUFFER_SIZE);
      const w = Math.max(width, oldWidth),
        h = Math.max(height, oldHeight);
      if (w > Math.min(viewport[0]!, max) || h > Math.min(viewport[1]!, max))
        throw new MotionError(
          "The requested surface exceeds the device limits",
        );
      renderer.setSize(w, h, false);
      // Browsers can clamp total area even within both dimension limits.
      // Leave the other views with the buffer they could use before.
      if (gl.drawingBufferWidth !== w || gl.drawingBufferHeight !== h) {
        renderer.setSize(oldWidth, oldHeight, false);
        throw new MotionError(
          "The browser could not allocate the requested surface",
        );
      }
    }
    const y = canvas.height - height;
    renderer.setViewport(0, y, width, height);
    renderer.setScissor(0, y, width, height);
    renderer.setScissorTest(true);
  }

  assertOpen() {
    if (this.closing) throw new MotionError("Device is closed");
  }

  acquire(client: Client) {
    this.assertOpen();
    this.clients.add(client);
    return () => {
      if (this.clients.delete(client)) this.release();
    };
  }

  dispose() {
    if (this.closing) return;
    this.closing = true;
    this.release();
  }

  private release() {
    if (!this.closing || this.clients.size) return;
    this.canvas.removeEventListener("webglcontextlost", this.onLoss);
    this.canvas.removeEventListener("webglcontextrestored", this.onRestore);
    this.renderer.dispose();
    this.renderer.forceContextLoss();
  }
}

export async function three(report: (event: Report) => void): Promise<Device> {
  try {
    const { ready } = await import("./ready.js");
    await ready();
    return new SharedDevice(
      new WebGLRenderer({ alpha: true, antialias: true }),
      report,
      // [LAW:effects-at-boundaries] Wall cost includes host CPU work even
      // while an injected simulation clock is held still.
      performance,
    );
  } catch (error) {
    throw failure("Cannot start the motion device", error);
  }
}
