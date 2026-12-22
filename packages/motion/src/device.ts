import { WebGLRenderer } from "three";
import { MotionError, failure, type Device, type Report } from "./contract.js";

interface Client {
  lost(error: MotionError): void;
  restored(): void;
}

// [LAW:single-enforcer] One renderer per device. Closing seals admission
// immediately, but the last mounted view still owns its lease.
export class SharedDevice implements Device {
  readonly canvas: HTMLCanvasElement;
  private readonly clients = new Set<Client>();
  private closing = false;
  private lost = false;

  constructor(
    readonly renderer: WebGLRenderer,
    readonly report: (event: Report) => void,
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
    this.lost = true;
    const error = new MotionError("Lost the graphics context");
    for (const client of [...this.clients]) client.lost(error);
    this.report({ kind: "fault", error });
  };

  private readonly onRestore = () => {
    this.lost = false;
    for (const client of this.clients) client.restored();
  };

  get available() {
    return !this.lost && !this.renderer.getContext().isContextLost();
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
  }
}

export async function three(report: (event: Report) => void): Promise<Device> {
  try {
    const { ready } = await import("./ready.js");
    await ready;
    return new SharedDevice(
      new WebGLRenderer({ alpha: true, antialias: true }),
      report,
    );
  } catch (error) {
    throw failure("Cannot start the motion device", error);
  }
}
