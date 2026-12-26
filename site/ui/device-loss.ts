// What this report reads of WebGPU's GPUDeviceLostInfo. The unit tests
// compile without the DOM library, so the seam names only the field it reads.
export interface DeviceLoss {
  message: string;
}

// [LAW:no-silent-failure] WebLLM logs a lost GPU device to the console and
// the next call fails on a freed object with no word of the cause. This worker
// never unloads, so every loss is unplanned, including the "destroyed" one
// WebLLM causes itself when a buffer allocation runs out of memory.
export function lossReport({ message }: DeviceLoss) {
  return [
    "Qwen lost its GPU device.",
    "The browser reported: " + (message || "no details."),
    "The GPU may be out of memory, or the browser reset a long GPU command.",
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
    void device.lost.then((loss) => report(lossReport(loss)));
    return device;
  };
}
