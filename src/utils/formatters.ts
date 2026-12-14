const CLAUDE_MODEL_PATTERN =
  /^(?:(?:global|apac|au|eu|us|us-east-\d|us-west-\d|eu-west-\d|eu-central-\d)\.)?(?:anthropic\.|azure_ai\/|bedrock\/|vertex_ai\/)?claude-(?:(?<family>opus|sonnet|haiku)-(?<newMajor>\d+)(?:-(?<newMinor>\d))?|(?<oldMajor>\d+)(?:-(?<oldMinor>\d))?-(?<oldFamily>opus|sonnet|haiku))(?:[-@]\d{8})?(?:-v\d+:\d+)?(?:-latest)?$/i;

const FRIENDLY_MODEL_PATTERN =
  /^(?<family>opus|sonnet|haiku)\s+(?<major>\d+)(?:\.(?<minor>\d))?$/i;

// A model's family and version, whichever spelling named it.
interface ModelVersion {
  readonly family: string;
  readonly major: string;
  readonly minor: string | undefined;
}

// A pattern alternative's groups, as a version only when it named both a
// family and a major: the type, not the pattern, proves the fields.
function versionOf(
  family: string | undefined,
  major: string | undefined,
  minor: string | undefined,
): ModelVersion | undefined {
  return family === undefined || major === undefined
    ? undefined
    : { family, major, minor };
}

// The id spellings put family and version in either order, and the
// pattern's two alternatives name them apart.
function idVersion(name: string): ModelVersion | undefined {
  const g = CLAUDE_MODEL_PATTERN.exec(name)?.groups ?? {};
  return (
    versionOf(g.family, g.newMajor, g.newMinor) ??
    versionOf(g.oldFamily, g.oldMajor, g.oldMinor)
  );
}

function friendlyVersion(name: string): ModelVersion | undefined {
  const g = FRIENDLY_MODEL_PATTERN.exec(name)?.groups ?? {};
  return versionOf(g.family, g.major, g.minor);
}

const versionText = ({ major, minor }: ModelVersion) =>
  [major, minor].filter((part) => part !== undefined).join(".");

export function formatModelName(rawName: string): string {
  if (!rawName) {
    return "Claude";
  }

  // [LAW:one-source-of-truth] strip variant decorations (e.g. " (1M context)",
  // "[1m]") so all callers see canonical "Family X.Y" output regardless of
  // whether the input came from model.id or model.display_name.
  const stripped = rawName
    .trim()
    .replace(/\s*\([^)]*\)\s*$/, "")
    .replace(/\s*\[[^\]]*\]\s*$/, "")
    .trim();

  const version = idVersion(stripped) ?? friendlyVersion(stripped);
  if (version === undefined) return stripped || rawName;
  const { family } = version;
  return `${family.charAt(0).toUpperCase()}${family.slice(1).toLowerCase()} ${versionText(version)}`;
}

export function shortenModelName(formatted: string): string {
  // [LAW:one-type-per-behavior] same parser, different rendering — operates on
  // the canonical output of formatModelName so callers don't reparse raw IDs.
  const version = friendlyVersion(formatted);
  return version === undefined
    ? formatted
    : `${version.family.charAt(0).toUpperCase()}${versionText(version)}`;
}

// [LAW:decomposition] Fish-shell `prompt_pwd` abbreviation: collapse every path
// segment EXCEPT the leaf to its leading character, keeping any leading dots so
// `.config` → `.c`. A pure string→string transform that knows nothing about
// home-collapse or project-relative logic — those live in the directory
// template and this abbreviates whatever collapsed display path they produce.
// `~/code/cc-candybar` → `~/c/cc-candybar`; a leading "/" is preserved because
// the empty pre-slash segment abbreviates to empty (`/usr/local/bin` → `/u/l/bin`).
export function abbreviatePath(path: string): string {
  const segments = path.split("/");
  // Leading dot-run plus the first following char (fish keeps dotfiles
  // legible: `.config` → `.c`, `..` → `..`); an empty segment stays empty.
  const abbreviated = segments
    .slice(0, -1)
    .map((seg) => seg.replace(/^(\.*.)[^]*$/, "$1"));
  return [...abbreviated, segments.at(-1)].join("/");
}
