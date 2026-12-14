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

  test("a reported brain path is that conversation's transcript under the session's app data directory", () => {
    const cliDir = "/Users/alice/.gemini/antigravity-cli";
    const reported =
      "/Users/alice/.gemini/antigravity/brain/conv-1/.system_generated/logs/transcript.jsonl";
    const resolved =
      "/Users/alice/.gemini/antigravity-cli/brain/conv-1/.system_generated/logs/transcript.jsonl";

    // The desktop app's sibling directory, where nothing is written.
    expect(resolveAntigravityTranscriptPath(reported, cliDir)).toBe(resolved);
    // Already the CLI's own.
    expect(resolveAntigravityTranscriptPath(resolved, cliDir)).toBe(resolved);
    // An app data directory the session's environment moved.
    expect(
      resolveAntigravityTranscriptPath(reported, "/opt/agy"),
    ).toBe("/opt/agy/brain/conv-1/.system_generated/logs/transcript.jsonl");
    // A path under the moved directory itself, and none at all, as reported.
    const moved = "/opt/agy/brain/conv-1/.system_generated/logs/transcript.jsonl";
    expect(resolveAntigravityTranscriptPath(moved, "/opt/agy")).toBe(moved);
    expect(resolveAntigravityTranscriptPath("", cliDir)).toBe("");
  });
});
