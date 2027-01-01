import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";

const here = dirname(fileURLToPath(import.meta.url));

test("captured artwork distinguishes RGB changes within its crop", {
  skip: process.platform !== "darwin",
}, () => {
  const directory = mkdtempSync(join(tmpdir(), "artwork-hash-"));
  try {
    const binary = join(directory, "fixture");
    execFileSync("/usr/bin/swiftc", [
      "-O", join(here, "artwork-hash.swift"), join(here, "artwork-hash.test.swift"),
      "-o", binary,
    ]);
    const hashes = Object.fromEntries(execFileSync(binary, { encoding: "utf8" })
      .trim().split("\n").map(line => line.split(" ")));
    assert.equal(hashes.same, hashes.original);
    for (const channel of ["red", "green", "blue"])
      assert.notEqual(hashes[channel], hashes.original, channel + " must change the artwork hash");
    assert.notEqual(hashes.laterRow, hashes.original, "the second cropped row must be included");
    assert.equal(hashes.alpha, hashes.original);
    assert.equal(hashes.outside, hashes.original);
  } finally {
    rmSync(directory, { recursive: true, force: true });
  }
});
