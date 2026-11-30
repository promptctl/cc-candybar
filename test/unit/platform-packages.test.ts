import { readdirSync, readFileSync } from "node:fs";
import path from "node:path";

import platforms from "../../npm/platforms.json" with { type: "json" };
import { PLATFORM_PACKAGES } from "../../src/install/platforms";

// npm/platforms.json is the list the release builds, stages and publishes,
// and install looks each package up by the name it derives. npm publishes
// each package under the name, os and cpu its own package.json gives, so
// those must say the same platform.
const NPM = path.resolve(__dirname, "..", "..", "npm");
const packageOf = (platform: string): unknown =>
  JSON.parse(readFileSync(path.join(NPM, `cc-candybar-${platform}`, "package.json"), "utf8"));

// Each target triple's halves, by the names Node gives the CPU and the OS.
const TARGET_ARCH: Record<string, string> = {
  x64: "x86_64",
  arm64: "aarch64",
};
const TARGET_OS: Record<string, string> = {
  darwin: "-apple-darwin",
  linux: "-unknown-linux-gnu",
};

test("a package directory exists for every platform, and no other", () => {
  expect(
    readdirSync(NPM, { withFileTypes: true })
      .filter((entry) => entry.isDirectory())
      .map((entry) => entry.name)
      .sort(),
  ).toEqual(Object.keys(platforms).map((platform) => `cc-candybar-${platform}`).sort());
});

test.each(Object.entries(platforms))(
  "%s is published under the name install looks up, built for its own os and cpu",
  (platform, target) => {
    const [os, cpu] = platform.split("-");
    expect(packageOf(platform)).toMatchObject({
      name: PLATFORM_PACKAGES[platform],
      os: [os],
      cpu: [cpu],
    });
    expect(target).toBe(`${TARGET_ARCH[cpu!]}${TARGET_OS[os!]}`);
  },
);
