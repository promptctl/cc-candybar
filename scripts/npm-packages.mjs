// The packages a release publishes, as publish.mjs ships them and as the
// trusted-publishing check asks npm about them.

import { readFileSync } from "node:fs";
import { resolve } from "node:path";

const readJson = (path) => JSON.parse(readFileSync(path, "utf8"));

// [LAW:no-silent-failure] A manifest that names no package stops whoever
// asked, rather than sending npm a name it never published.
function packageAt(dir) {
  const { name } = readJson(resolve(dir, "package.json"));
  if (typeof name !== "string" || name === "")
    throw new Error(`${resolve(dir, "package.json")} names no package`);
  return { name, dir };
}

// [LAW:one-source-of-truth] A release's packages: one per platform the
// native client is built and staged for, and the main package that depends
// on them. Each name is the one its own package.json gives it, which is the
// name npm publishes.
export function releasePackages(root) {
  const platforms = Object.keys(
    readJson(resolve(root, "npm", "platforms.json")),
  ).map((platform) =>
    packageAt(resolve(root, "npm", `cc-candybar-${platform}`)),
  );
  return { platforms, main: packageAt(root) };
}
