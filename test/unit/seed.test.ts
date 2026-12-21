import { hashUtf16, seedByCodePoint } from "../../src/utils/seed";

// Existing settings and effect phases each depend on their own sequence.
// Use the same starting value so only the treatment of the emoji differs.
test("settings and noise keep their established non-BMP seeds", () => {
  expect(seedByCodePoint(0x811c9dc5, "🍬")).toBe(0xea55340b);
  expect(hashUtf16("🍬")).toBe(0x8d2ee8b5);
});
