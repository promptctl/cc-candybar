// The native client's digests as its build job hands them to publish
// (.github/workflows/release.yml), and publish's check of the binaries it
// downloaded against them.
import { entries, oneOf, parsedText, read } from "../../src/utils/wire-shape";

const SHA256 = parsedText((raw) => (/^[0-9a-f]{64}$/.test(raw) ? raw : null));

/** Each platform's binary by its sha256, as the build job made it. */
export type Digests = ReadonlyMap<string, string>;

// [LAW:parse-dont-validate] The build job's `digests` output, `{platform:
// sha256}`, over exactly the platforms the packages are published for, read
// as every value another process wrote is.
export function parseDigests(json: string, platforms: readonly string[]): Digests {
  const digests = read(entries<Record<string, string>>(oneOf(platforms), SHA256), JSON.parse(json));
  if (digests.kind === "missed")
    throw new Error(
      `native digests: not a sha256 of a published platform at ${digests.at.map((at) => at || "the top").join(", ")}: ${json}`,
    );
  const missing = platforms.filter((platform) => !Object.hasOwn(digests.value, platform));
  if (missing.length > 0) throw new Error(`native digests: none for ${missing.join(", ")}: ${json}`);
  return new Map(Object.entries(digests.value));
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
