import { watchDeviceLoss } from "../../site/ui/device-loss";

type Info = { reason: "unknown" | "destroyed"; message: string };

function adapter() {
  const losses: ((info: Info) => void)[] = [];
  const target = {
    requestDevice: async (label: string) => ({
      label,
      lost: new Promise<Info>((resolve) => losses.push(resolve)),
    }),
  };
  return { target, losses };
}

test("a device the browser loses is reported in its words, with what the visitor can do", async () => {
  const { target, losses } = adapter();
  const reports: string[] = [];
  watchDeviceLoss(target, (message) => reports.push(message));
  const device = await target.requestDevice("qwen");
  expect(device.label).toBe("qwen");
  losses[0]!({ reason: "unknown", message: "GPU memory exhausted" });
  await Promise.resolve();
  expect(reports).toEqual([
    "Qwen lost its GPU device.\nGPU memory exhausted\nThe GPU may be out of memory. Send a message to reload Qwen, or choose a smaller model.",
  ]);
});

test("a device destroyed by an unload is not a loss", async () => {
  const { target, losses } = adapter();
  const reports: string[] = [];
  watchDeviceLoss(target, (message) => reports.push(message));
  await target.requestDevice("qwen");
  losses[0]!({ reason: "destroyed", message: "" });
  await Promise.resolve();
  expect(reports).toEqual([]);
});
