// The packages a release publishes, as publish.mjs ships them and as the
// npm-trust check asks npm about them.

import { readFileSync } from "node:fs";
import { resolve } from "node:path";

const readJson = (path) => JSON.parse(readFileSync(path, "utf8"));

// [LAW:one-source-of-truth] The platforms are the ones the native client is
// built and staged for, and each package's name is the one its own
// package.json gives it, which is the name npm publishes.
export const platforms = (root) =>
  Object.keys(readJson(resolve(root, "npm", "platforms.json")));
export const platformDir = (root, platform) =>
  resolve(root, "npm", `cc-candybar-${platform}`);

// [LAW:no-silent-failure] A manifest that names no package stops whoever
// asked, rather than sending npm a name it never published.
export function packageName(dir) {
  const { name } = readJson(resolve(dir, "package.json"));
  if (typeof name !== "string" || name === "")
    throw new Error(`${resolve(dir, "package.json")} names no package`);
  return name;
}

// The platform packages, then the main package that depends on them.
export const packageNames = (root) => [
  ...platforms(root).map((platform) =>
    packageName(platformDir(root, platform)),
  ),
  packageName(root),
];
