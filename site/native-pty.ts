import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { gunzipSync } from "node:zlib";

declare const ptyFiles: Record<string, string>;

// [LAW:effects-at-boundaries] Node loads native addons from disk. Stage only
// this host's binding and its loader out of the standalone download.
export function loadPty(): typeof import("node-pty") {
  const platform = process.platform + "-" + process.arch;
  const binding = `prebuilds/${platform}/`;
  if (!Object.hasOwn(ptyFiles, binding + "pty.node")) {
    throw new Error(`The Claude terminal supports macOS and glibc Linux on x64 or arm64. This host is ${platform}.`);
  }
  const dir = mkdtempSync(join(tmpdir(), "candybar-terminal-"));
  process.once("exit", () => rmSync(dir, { recursive: true, force: true }));
  for (const [file, compressed] of Object.entries(ptyFiles)) {
    if (!file.startsWith("lib/") && !file.startsWith(binding)) continue;
    const destination = join(dir, file);
    mkdirSync(dirname(destination), { recursive: true });
    // The Darwin binding executes its companion directly.
    writeFileSync(destination, gunzipSync(Buffer.from(compressed, "base64")), {
      mode: file.endsWith("/spawn-helper") ? 0o700 : 0o600,
    });
  }
  // [LAW:one-way-deps] exception: this path is the same build-time package
  // unpacked above, at the private location where Node can load its binding.
  // eslint-disable-next-line zones/import-direction
  return createRequire(__filename)(join(dir, "lib", "index.js"));
}
