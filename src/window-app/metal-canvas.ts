type CanvasGrant = string | { token: string };

export interface CanvasHost {
  postMessage(
    request:
      | { width: number; height: number; canDrain: 1 }
      | { end: string }
      | { drain: string },
  ): Promise<CanvasGrant | null>;
}

interface Display {
  canvas: {
    width: number;
    height: number;
    getBoundingClientRect(): {
      left: number;
      top: number;
      width: number;
      height: number;
    };
  };
  readPixels(into: Uint8Array<ArrayBuffer>): boolean;
}

// WebKit keeps the original picture under the native surface. If the
// host cannot take a frame, revealing that canvas continues the same
// transition without rebuilding its world or moving the clock.
export function metalCanvas(
  child: Pick<typeof globalThis, "fetch">,
  host: CanvasHost,
  display: Display,
) {
  const { canvas } = display;
  let disposed = false;
  let grant: { token: string; canDrain: boolean } | undefined;
  let pixels = new Uint8Array(0);
  function release(id: string) {
    void host.postMessage({ end: id }).catch(console.warn);
  }
  function dispose() {
    disposed = true;
    if (grant) release(grant.token);
    grant = undefined;
  }
  void host
    .postMessage({ width: canvas.width, height: canvas.height, canDrain: 1 })
    .then((reply) => {
      if (reply === null) return;
      const canDrain = typeof reply !== "string";
      const token = typeof reply === "string" ? reply : reply.token;
      if (disposed) release(token);
      else grant = { token, canDrain };
    }, console.warn);

  // WebGL's default framebuffer is valid in the drawing task. Read it
  // before yielding, then reuse the storage after the host has replied.
  async function submit() {
    if (!grant) return true;
    const { token } = grant;
    try {
      const { width: w, height: h } = canvas;
      const { left, top, width, height } = canvas.getBoundingClientRect();
      if (pixels.length !== w * h * 4) pixels = new Uint8Array(w * h * 4);
      if (!display.readPixels(pixels)) {
        dispose();
        return false;
      }
      const response = await child.fetch(
        `candybar-frame://panel/${token}/${w}/${h}/${left}/${top}/${width}/${height}`,
        { method: "POST", body: pixels },
      );
      if (response.ok) return true;
    } catch (error) {
      if (!disposed) console.warn(error);
    }
    dispose();
    return false;
  }
  async function drain() {
    if (grant?.canDrain) await host.postMessage({ drain: grant.token });
  }
  return { submit, drain, dispose };
}
