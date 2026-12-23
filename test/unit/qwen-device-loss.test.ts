import { lossReport, watchDeviceLoss, type DeviceLoss } from "../../site/ui/device-loss";

test("a device the browser loses is reported in its words, with what the visitor can do", () => {
  expect(lossReport({ reason: "unknown", message: "GPU memory exhausted" })).toBe(
    "Qwen lost its GPU device.\nThe browser reported: GPU memory exhausted\nThe GPU may be out of memory. Send a message to reload Qwen, or choose a smaller model.",
  );
});

test("a loss the browser gives no words for still says so", () => {
  expect(lossReport({ reason: "unknown", message: "" })).toContain("The browser reported: no details.");
});

test("a device destroyed by an unload is not a loss", () => {
  expect(lossReport({ reason: "destroyed", message: "" })).toBeUndefined();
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
  lose({ reason: "unknown", message: "GPU memory exhausted" });
  expect(await reported).toContain("GPU memory exhausted");
});
