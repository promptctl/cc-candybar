#!/usr/bin/env tsx
// Publish's native client (.github/workflows/release.yml): checks each binary
// downloaded from the build job against the digest that job output, and
// stages them into their platform packages only when every one matches.
//
//   NATIVE_DIGESTS='<the build job's digests>' tsx scripts/stage-native.ts <download dir>
import { createHash } from "node:crypto";
import { chmodSync, copyFileSync, existsSync, mkdirSync, readFileSync } from "node:fs";
import path from "node:path";

import platforms from "../npm/platforms.json" with { type: "json" };
import { digestFailures, parseDigests } from "./lib/native-digests";

const ROOT = path.resolve(import.meta.dirname, "..");

// [LAW:parse-dont-validate] The one boundary: the inputs are read here and
// parsed into the check's types.
const [downloads] = process.argv.slice(2);
const json = process.env.NATIVE_DIGESTS;
if (!downloads || !json)
  throw new Error(
    "usage: NATIVE_DIGESTS=<the build job's digests> stage-native.ts <download dir>",
  );
// [LAW:one-source-of-truth] The published platforms, as the build job reads
// them. Every platform staged below is one whose digest was checked, because
// both are the digests' own platforms.
const built = parseDigests(json, Object.keys(platforms));

const binary = (platform: string) => path.join(downloads, platform, "cc-candybar");
const sha256 = (file: string) => createHash("sha256").update(readFileSync(file)).digest("hex");
const downloaded = new Map(
  [...built.keys()].map((platform) => [
    platform,
    existsSync(binary(platform)) ? sha256(binary(platform)) : undefined,
  ]),
);

// [LAW:no-silent-failure] Every mismatch is named, and nothing is staged
// unless all of them are the build's.
const failed = digestFailures(built, downloaded);
for (const line of failed) console.log(`::error title=Not the binary its build made::${line}`);
if (failed.length > 0) process.exit(1);

for (const [platform, digest] of built) {
  const bin = path.join(ROOT, "npm", `cc-candybar-${platform}`, "bin");
  mkdirSync(bin, { recursive: true });
  copyFileSync(binary(platform), path.join(bin, "cc-candybar"));
  chmodSync(path.join(bin, "cc-candybar"), 0o755);
  console.log(`${platform}: staged the binary its build made, sha256 ${digest}`);
}
