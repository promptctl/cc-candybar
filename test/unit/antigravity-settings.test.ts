import {
  ANTIGRAVITY_APP_DATA_DIR_ENV,
  antigravityAppDataDir,
  antigravitySettingsPath,
  antigravitySyntheticSessionId,
  detectAntigravityAppDataDir,
  isAntigravityHook,
  isSyntheticAntigravitySessionId,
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

  test("synthetic session IDs are deterministic and recognizable", () => {
    const withPid = antigravitySyntheticSessionId(4242);
    expect(withPid).toBe("agy-pid-4242");
    expect(isSyntheticAntigravitySessionId(withPid)).toBe(true);

    const fallback = antigravitySyntheticSessionId(undefined);
    expect(fallback).toBe("agy-pending");
    expect(isSyntheticAntigravitySessionId(fallback)).toBe(true);

    expect(
      isSyntheticAntigravitySessionId("3a0378a0-5abd-4b14-aefd-1bfdd0b08cd9"),
    ).toBe(false);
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
