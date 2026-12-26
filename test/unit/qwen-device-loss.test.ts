import { lossReport, watchDeviceLoss, type DeviceLoss } from "../../site/ui/device-loss";

test("a device the browser loses is reported in its words", () => {
  expect(lossReport({ message: "GPU memory exhausted" })).toBe(
    "Qwen lost its GPU device.\nThe browser reported: GPU memory exhausted\nThe GPU may be out of memory, or the browser reset a long GPU command.",
  );
});

test("a loss the browser gives no words for still says so", () => {
  expect(lossReport({ message: "" })).toContain("The browser reported: no details.");
});

test("every device the adapter grants is watched, and reaches the caller unchanged", async () => {
  let lose: (loss: DeviceLoss) => void = () => {};
  const target = {
    requestDevice: async (label: string) => ({
      label,
      lost: new Promise<DeviceLoss>((resolve) => (lose = resolve)),
    }),
  };
  const reported = new Promise<string>((resolve) => watchDeviceLoss(target, resolve));
  const device = await target.requestDevice("qwen");
  expect(device.label).toBe("qwen");
  // WebLLM destroys the device itself when an allocation runs out of memory.
  lose({ message: "Device was destroyed." });
  expect(await reported).toContain("Device was destroyed.");
});
