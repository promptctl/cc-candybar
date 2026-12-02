import { processLauncher } from "../helpers/host";
import { systemProbe } from "../../src/proc/process-fingerprint";

const probe = systemProbe(processLauncher);

describe("the system probe", () => {
  test("a pid the kernel refuses to signal is not ours", () => {
    const denied = jest.spyOn(process, "kill").mockImplementation(() => {
      throw Object.assign(new Error("permission denied"), { code: "EPERM" });
    });
    try {
      expect(probe.alive(123)).toBe(false);
      expect(denied).toHaveBeenCalledWith(123, 0);
    } finally {
      denied.mockRestore();
    }
  });
});
