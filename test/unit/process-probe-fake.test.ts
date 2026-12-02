import { fakeProbe } from "../../src/proc/process-probe-fake";

describe("the fake probe", () => {
  test("a process ps cannot read is alive to a signal and unavailable to a read", async () => {
    const probe = fakeProbe();
    probe.start(7, null);
    expect(probe.alive(7)).toBe(true);
    expect((await probe.startTime(7)).kind).toBe("unavailable");
  });

  test("a pid nobody started is neither alive nor readable", async () => {
    const probe = fakeProbe();
    expect(probe.alive(99)).toBe(false);
    expect((await probe.startTime(99)).kind).toBe("unavailable");
  });
});
