// The native client's digests as its build job hands them to publish
// (.github/workflows/release.yml), and publish's check of the binaries it
// downloaded against them.

const SHA256 = /^[0-9a-f]{64}$/;

/** Each platform's binary by its sha256, as the build job made it. */
export type Digests = ReadonlyMap<string, string>;

// [LAW:parse-dont-validate] The build job's `digests` output, `{platform:
// sha256}`, over exactly the platforms the packages are published for.
export function parseDigests(json: string, platforms: readonly string[]): Digests {
  const parsed: unknown = JSON.parse(json);
  if (typeof parsed !== "object" || parsed === null || Array.isArray(parsed))
    throw new Error(`native digests: not an object of platforms: ${json}`);
  const entries = Object.entries(parsed);
  const named = entries.map(([platform]) => platform);
  const missing = platforms.filter((platform) => !named.includes(platform));
  const unknown = named.filter((platform) => !platforms.includes(platform));
  if (missing.length > 0 || unknown.length > 0)
    throw new Error(
      `native digests: they must name every published platform and no other (missing: ${missing.join(", ") || "none"}; unknown: ${unknown.join(", ") || "none"})`,
    );
  return new Map(
    entries.map(([platform, digest]) => {
      if (typeof digest !== "string" || !SHA256.test(digest))
        throw new Error(`native digests: ${platform} has no sha256: ${String(digest)}`);
      return [platform, digest];
    }),
  );
}

// [LAW:single-enforcer] Publish ships a binary only if it is the one the build
// job made: the artifact can be replaced by any job in the run, and the job's
// outputs only by that job.
export function digestFailures(
  built: Digests,
  downloaded: ReadonlyMap<string, string | undefined>,
): string[] {
  return [...built].flatMap(([platform, digest]) => {
    const found = downloaded.get(platform);
    if (found === undefined) return [`${platform}: no binary was downloaded`];
    return found === digest
      ? []
      : [`${platform}: sha256 ${found}, but its build made ${digest}`];
  });
}
