// What this report reads of WebGPU's GPUDeviceLostInfo. The unit tests
// compile without the DOM library, so the seam names only these two fields.
export interface DeviceLoss {
  reason: "unknown" | "destroyed";
  message: string;
}

// [LAW:no-silent-failure] WebLLM logs a lost GPU device to the console and
// unloads the model, so the next call fails on a freed object with no word of
// the cause. An unload destroys its device on purpose, and the browser says
// so in the reason. Any other loss is reported in the browser's own words.
export function lossReport({ reason, message }: DeviceLoss) {
  if (reason === "destroyed") return undefined;
  return [
    "Qwen lost its GPU device.",
    "The browser reported: " + (message || "no details."),
    "The GPU may be out of memory. Send a message to reload Qwen, or choose a smaller model.",
  ].join("\n");
}

// The worker owns the GPU, so it watches every device it grants WebLLM.
export function watchDeviceLoss(
  adapter: { requestDevice(...args: unknown[]): Promise<{ lost: Promise<DeviceLoss> }> },
  report: (message: string) => void,
) {
  const request = adapter.requestDevice;
  adapter.requestDevice = async function (this: unknown, ...args: unknown[]) {
    const device = await request.apply(this, args);
    void device.lost.then((loss) => {
      const message = lossReport(loss);
      if (message) report(message);
    });
    return device;
  };
}
