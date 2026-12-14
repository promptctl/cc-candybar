import {
  ANTIGRAVITY_APP_DATA_DIR_ENV,
  antigravityAppDataDir,
  antigravitySettingsPath,
  detectAntigravityAppDataDir,
  isAntigravityHook,
  resolveAntigravityTranscriptPath,
} from "../../src/agents/antigravity";

describe("antigravity-settings", () => {
  test("isAntigravityHook matches only objects with product === 'antigravity'", () => {
    expect(isAntigravityHook({ product: "antigravity" })).toBe(true);
    expect(isAntigravityHook({ product: "claude-code" })).toBe(false);
    expect(isAntigravityHook({})).toBe(false);
    expect(isAntigravityHook(null)).toBe(false);
    expect(isAntigravityHook(["antigravity"])).toBe(false);
  });

  test("app data directory detection honors ANTIGRAVITY_APP_DATA_DIR and defaults to ~/.gemini/antigravity-cli", () => {
    expect(detectAntigravityAppDataDir({}, "/work")).toBeUndefined();
    expect(
      detectAntigravityAppDataDir(
        { [ANTIGRAVITY_APP_DATA_DIR_ENV]: "  " },
        "/work",
      ),
    ).toBeUndefined();
    expect(
      detectAntigravityAppDataDir(
        { [ANTIGRAVITY_APP_DATA_DIR_ENV]: "custom-agy" },
        "/work",
      ),
    ).toBe("/work/custom-agy");
    expect(antigravityAppDataDir(undefined, "/Users/alice")).toBe(
      "/Users/alice/.gemini/antigravity-cli",
    );
    expect(antigravityAppDataDir("/opt/agy", "/Users/alice")).toBe("/opt/agy");
    expect(
      antigravitySettingsPath("/Users/alice/.gemini/antigravity-cli"),
    ).toBe("/Users/alice/.gemini/antigravity-cli/settings.json");
  });

  test("resolveAntigravityTranscriptPath rewrites sibling desktop path into CLI appDataDir when absent", () => {
    const cliDir = "/Users/alice/.gemini/antigravity-cli";
    const reported =
      "/Users/alice/.gemini/antigravity/brain/conv-1/.system_generated/logs/transcript.jsonl";
    const resolved =
      "/Users/alice/.gemini/antigravity-cli/brain/conv-1/.system_generated/logs/transcript.jsonl";

    // Reported path missing, CLI appDataDir present -> rewrite
    expect(
      resolveAntigravityTranscriptPath(reported, cliDir, (p) => p === cliDir),
    ).toBe(resolved);

    // Reported path already exists -> keep verbatim
    expect(
      resolveAntigravityTranscriptPath(
        reported,
        cliDir,
        (p) => p === reported || p === cliDir,
      ),
    ).toBe(reported);

    // Already pointing at CLI path -> keep verbatim
    expect(
      resolveAntigravityTranscriptPath(resolved, cliDir, (p) => p === cliDir),
    ).toBe(resolved);

    // Neither reported path nor CLI appDataDir exists -> keep verbatim
    expect(
      resolveAntigravityTranscriptPath(reported, cliDir, () => false),
    ).toBe(reported);

    // Empty path -> empty
    expect(resolveAntigravityTranscriptPath("", cliDir, () => true)).toBe("");
  });
});
