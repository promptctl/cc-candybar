import { WebGLRenderer } from "three";
import {
  deviceBrand,
  MotionError,
  failure,
  runAll,
  type Device,
  type Report,
} from "./contract.js";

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

  constructor(
    readonly renderer: WebGLRenderer,
    readonly report: (event: Report) => void,
    readonly measure: Pick<Performance, "now">,
  ) {
    this.canvas = renderer.domElement;
    this.canvas.addEventListener("webglcontextlost", this.onLoss);
    this.canvas.addEventListener("webglcontextrestored", this.onRestore);
    renderer.debug.onShaderError = (gl, program) => {
      throw new MotionError(
        `Motion shader failed: ${gl.getProgramInfoLog(program)}`,
      );
    };
  }

  private readonly onLoss = () => {
    const error = new MotionError("Lost the graphics context");
    runAll([...this.clients].map((client) => () => client.lost(error)));
  };

  private readonly onRestore = () => {
    runAll([...this.clients].map((client) => () => client.restored()));
  };

  get available() {
    return !this.renderer.getContext().isContextLost();
  }

  // [LAW:composability] The shared buffer grows to fit its largest view.
  // Alternating a bar and a panel changes the viewport, not the allocation.
  viewport(width: number, height: number) {
    const { renderer, canvas } = this;
    if (!this.available) throw new MotionError("Graphics context unavailable");
    if (width > canvas.width || height > canvas.height)
      renderer.setSize(
        Math.max(width, canvas.width),
        Math.max(height, canvas.height),
        false,
      );
    const gl = renderer.getContext();
    if (
      gl.drawingBufferWidth !== canvas.width ||
      gl.drawingBufferHeight !== canvas.height
    )
      throw new MotionError("The requested surface exceeds the device limits");
    const y = canvas.height - height;
    renderer.setViewport(0, y, width, height);
    renderer.setScissor(0, y, width, height);
    renderer.setScissorTest(true);
  }

  acquire(client: Client) {
    if (this.closing) throw new MotionError("Device is closed");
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
