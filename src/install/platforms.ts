import fs from "node:fs";
import { createRequire } from "node:module";
import path from "node:path";
import { readTextIfPresent } from "../utils/regular-text";
import { candybarCommandIn } from "../package-layout.js";

import platforms from "../../npm/platforms.json" with { type: "json" };

// [LAW:one-type-per-behavior] One platform → one package name; the render
// entry is the same contract everywhere, only the artifact differs.
// [LAW:one-source-of-truth] The platforms a native client ships for are the
// ones the release builds and publishes: `install` stages from them.
export const PLATFORM_PACKAGES: Readonly<Record<string, string>> =
  Object.fromEntries(
    Object.keys(platforms).map((platform) => [
      platform,
      `@promptctl/cc-candybar-${platform}`,
    ]),
  );

// [LAW:effects-at-boundaries] The key of the machine this process runs on, read
// where install stages: the lookups below take a key, so a test names the
// platform it means.
export const machinePlatform = (
  os: NodeJS.Platform = process.platform,
): string => `${os}-${process.arch}`;

export function shipsNative(platform: string, arch: string): boolean {
  return `${platform}-${arch}` in PLATFORM_PACKAGES;
}

// [LAW:one-source-of-truth] One lookup of a file the running platform's
// package ships, for everything install stages from it: the package is named
// by platform and arch (PLATFORM_PACKAGES) and resolved from the installed
// bundle's own node_modules, where the optional dependency lives — anchored
// to the bundle's real location, not this module's compiled form (which
// ts-jest loads as CJS where import.meta is illegal).
type PlatformPackageFile =
  | { kind: "found"; path: string }
  | { kind: "no-package"; platform: string }
  | { kind: "missing"; pkgName: string };

export function platformPackageFile(
  sourceDist: string,
  file: string,
  platform: string,
): PlatformPackageFile {
  const pkgName = PLATFORM_PACKAGES[platform];
  if (pkgName === undefined) return { kind: "no-package", platform };
  try {
    return {
      kind: "found",
      path: createRequire(sourceDist).resolve(`${pkgName}/${file}`),
    };
  } catch {
    return { kind: "missing", pkgName };
  }
}

// A source build can use an explicitly installed copy of its matching client.
// npm resolution alone can find an unrelated version higher in the tree.
export function checkoutPackageClient(
  checkout: string,
  platform: string,
  version: string,
): string | undefined {
  const name = PLATFORM_PACKAGES[platform];
  if (name === undefined) return undefined;
  const dir = path.join(checkout, "node_modules", name);
  const manifestPath = path.join(dir, "package.json");
  const text = readTextIfPresent(manifestPath);
  if (text === null) return undefined;
  let manifest;
  try {
    manifest = JSON.parse(text);
  } catch (error) {
    throw new Error(`Cannot read ${manifestPath}: ${String(error)}`, {
      cause: error,
    });
  }
  if (manifest?.name !== name || manifest.version !== version) return undefined;
  const file = candybarCommandIn(dir);
  return fs.lstatSync(file, { throwIfNoEntry: false }) === undefined
    ? undefined
    : file;
}

export const PROCESS_READER = "cc-candybar-process.node";

// A checkout and the stable install have adjacent binaries. An npm bundle
// finds its native executable through its own platform dependency.
export function macBinary(bundle: string, name: string): string | undefined {
  const adjacent = path.resolve(path.dirname(bundle), "../bin", name);
  if (fs.existsSync(adjacent)) return adjacent;
  const shipped = platformPackageFile(
    bundle,
    "bin/" + name,
    machinePlatform("darwin"),
  );
  return shipped.kind === "found" ? shipped.path : undefined;
}
