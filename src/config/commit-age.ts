// The public age variable reports seconds. The bundled label shows just its
// largest whole unit. These are the units used for both output and its expiry.
import type { ValidatedConfig } from "./dsl-types.js";

const units = [
  { seconds: 1, suffix: "s" },
  { seconds: 60, suffix: "m" },
  { seconds: 3600, suffix: "h" },
  { seconds: 86400, suffix: "d" },
  { seconds: 604800, suffix: "w" },
] as const;

export const ageUnitSeconds = (age: number): number =>
  units.findLast((unit) => unit.seconds <= age)?.seconds ?? 1;

export const formatCommitAge =
  units
    .map(({ seconds, suffix }, i) => {
      const next = units[i + 1];
      const condition = next
        ? (i ? "{{ else if lt . " : "{{ if lt . ") + next.seconds + " }}"
        : "{{ else }}";
      return (
        condition + (i ? "{{ div . " + seconds + " }}" : "{{ . }}") + suffix
      );
    })
    .join("") + "{{ end }}";

export const commitSeconds =
  "{{ if gt .git.committedAt 0 }}{{ elapsedSeconds .git.committedAt }}{{ else }}0{{ end }}";
const label = (age: string) =>
  "{{ if .settings.age }}{{ $age := " +
  age +
  ' }}{{ if gt $age 0 }} ◷ {{ template "formatTimeSince" $age }}{{ end }}{{ end }}';
export const commitAgeLabel = label(".git.timeSinceCommit");

const compiled = new WeakMap<
  ValidatedConfig["helpers"],
  ValidatedConfig["helpers"]
>();

// The compile key includes the chosen body. Only the unmodified bundled
// seconds → label expression can round its argument before calling the
// formatter. Other users of the seconds variable always get its exact value.
export function commitAgeHelpers(
  config: ValidatedConfig,
): typeof config.helpers {
  const seconds = config.variables["git.timeSinceCommit"];
  if (
    seconds?.kind !== "template" ||
    seconds.template !== commitSeconds ||
    seconds.type !== "number" ||
    seconds.default !== undefined ||
    config.helpers.gitAge !== commitAgeLabel ||
    config.helpers.formatTimeSince !== formatCommitAge
  )
    return config.helpers;
  let helpers = compiled.get(config.helpers);
  if (helpers === undefined) {
    // Named helpers may be called with an authored dictionary as dot. Its
    // timeSinceCommit is a supplied value and does not read the bar's clock.
    helpers = {
      ...config.helpers,
      gitAge:
        "{{ if isBarRoot . }}" +
        label("displayElapsedSeconds .git.committedAt") +
        "{{ else }}" +
        commitAgeLabel +
        "{{ end }}",
    };
    compiled.set(config.helpers, helpers);
  }
  return helpers;
}
