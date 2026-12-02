import vector from "../../fixtures/session-environment-key.json";
import { environmentKey } from "../../../src/daemon/foundations/session-env";

describe("a reported environment", () => {
  test("agrees with the native wire digest for numeric, escaped and non-ASCII names and values", () => {
    expect(environmentKey(Object.fromEntries(vector.pairs))).toBe(
      vector.sha256,
    );
    expect(
      environmentKey(Object.fromEntries([...vector.pairs].reverse())),
    ).toBe(vector.sha256);
  });
});
