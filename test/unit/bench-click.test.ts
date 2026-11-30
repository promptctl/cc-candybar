// The click group times a link the daemon opens and then refuses at admission:
// its signature passes, its unknown verb runs nothing, and the event the daemon
// writes for it names the link the group finds that event by.

import { parseClick } from "../../src/daemon/click-reading";
import { benchLink } from "../../scripts/bench/suites/click";
import { TEST_SIGNER } from "../helpers/link-signer";

describe("a click benchmark's link", () => {
  it("opens under the daemon's key and is refused for its verb, naming the link", () => {
    const { link, signed } = benchLink(TEST_SIGNER, "bench-run-0");
    expect(parseClick(signed, TEST_SIGNER)).toEqual({
      kind: "refused",
      problem: "unknown click verb: bench-run-0",
      signed: { link, verb: "bench-run-0" },
    });
  });
});
