import fs from "node:fs";
import path from "node:path";
// [LAW:one-source-of-truth] THE root of the package or checkout a bundle runs
// from: its grandparent, `<root>/dist/index.mjs` as published and built, and
// `<root>/src/index.ts` run from source. Pass the bundle Node loaded, links
// resolved; a global install's commands are links in a bin directory far from
// the package.
export function packageRootOf(bundlePath: string): string {
  return path.dirname(path.dirname(bundlePath));
}

// THE reading of "this bundle was built in a source checkout": it is a checkout
// exactly when its package root holds `src`. The installer uses it to recognize
// a source checkout.
export function sourceCheckoutOf(bundlePath: string): string | null {
  const root = packageRootOf(bundlePath);
  return fs.existsSync(path.join(root, "src")) ? root : null;
}

// Launch helpers are staged with the build, including when the host itself
// was started from TypeScript in a development checkout.
export function attachBundleOf(
  runningBundle: string,
  installedBundle: string,
): string {
  const checkout = sourceCheckoutOf(runningBundle);
  return checkout === null
    ? installedBundle
    : path.join(checkout, "dist", "index.mjs");
}

// [LAW:one-source-of-truth] The digest this bundle was stamped with, `null`
// when it carries none (untranspiled under Jest, or built by something other
// than tsdown.config.ts). The one read of `__SOURCE_DIGEST__`: the daemon
// reports its running bundle in stats so a client can tell builds of the
// same version apart. A source checkout rebuilds without bumping the version.
export function bakedDigest(): string | null {
  return typeof __SOURCE_DIGEST__ === "undefined" ? null : __SOURCE_DIGEST__;
}
