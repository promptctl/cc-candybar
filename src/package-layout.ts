import path from "path-browserify";

// Where things sit in a cc-candybar package: as published, as an install
// stages it, and as a source checkout builds it. Read by the client, the
// renderer and the daemon alike, so it imports nothing of theirs.

// [LAW:one-source-of-truth] THE root of the package or checkout a bundle runs
// from: its grandparent, `<root>/dist/index.mjs` as published and built, and
// `<root>/src/index.ts` run from source. Pass the bundle Node loaded, links
// resolved; a global install's commands are links in a bin directory far from
// the package.
export function packageRootOf(bundlePath: string): string {
  return path.dirname(path.dirname(bundlePath));
}

// The directory of a package's commands.
export const binDirOf = (root: string): string => path.join(root, "bin");

// [LAW:one-source-of-truth] The `cc-candybar` command of a package, as the
// package ships it and an install stages it.
export const candybarCommandIn = (root: string): string =>
  path.join(binDirOf(root), "cc-candybar");

// The `cc-candybar` of the package a bundle runs from.
export const candybarCommandOf = (bundlePath: string): string =>
  candybarCommandIn(packageRootOf(bundlePath));

// [LAW:one-source-of-truth] THE built bundle of a package, which every
// command of it runs under node: `<root>/dist/index.mjs`.
export const candybarBundleIn = (root: string): string =>
  path.join(root, "dist", "index.mjs");

// The built bundle of the package a bundle runs from: itself as published
// and built, the checkout's build for one run from source.
export const candybarBundleOf = (bundlePath: string): string =>
  candybarBundleIn(packageRootOf(bundlePath));
