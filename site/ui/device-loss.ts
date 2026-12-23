type Granted = {
  lost: Promise<{ reason: "unknown" | "destroyed"; message: string }>;
};

// [LAW:no-silent-failure] WebLLM logs a lost GPU device to the console and
// unloads the model, so the next call fails on a freed object with no word of
// the cause. The worker owns the GPU, so it watches every device it grants
// WebLLM and reports a loss in the browser's own words. An unload destroys its
// device on purpose, and the browser says so in the reason.
export function watchDeviceLoss<D extends Granted>(
  adapter: { requestDevice(...args: never[]): Promise<D> },
  report: (message: string) => void,
) {
  const request = adapter.requestDevice;
  adapter.requestDevice = async function (this: unknown, ...args: never[]) {
    const device = await request.apply(this, args);
    void device.lost.then(({ reason, message }) => {
      if (reason === "unknown")
        report(
          [
            "Qwen lost its GPU device.",
            message,
            "The GPU may be out of memory. Send a message to reload Qwen, or choose a smaller model.",
          ]
            .filter(Boolean)
            .join("\n"),
        );
    });
    return device;
  };
}
