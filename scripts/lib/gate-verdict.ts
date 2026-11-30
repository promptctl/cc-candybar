// The Test gate's verdict over the jobs it waits on (.github/workflows/release.yml).

const RESULTS = ["success", "failure", "cancelled", "skipped"] as const;
export type JobResult = (typeof RESULTS)[number];

export interface Needs {
  /** The jobs that must each succeed, by name. */
  readonly jobs: ReadonlyArray<{
    readonly job: string;
    readonly result: JobResult;
  }>;
  /** The job that builds the Mac apps, whose own result is not their proof. */
  readonly macBuild: { readonly job: string; readonly result: JobResult };
}

// [LAW:parse-dont-validate] `toJSON(needs)` as the workflow hands it over:
// every job with a result GitHub reports, the Mac apps' build among them.
export function parseNeeds(json: string, macBuild: string): Needs {
  const entries = Object.entries(
    JSON.parse(json) as Record<string, { result: unknown }>,
  ).map(([job, { result }]) => {
    if (!RESULTS.includes(result as JobResult))
      throw new Error(`gate: ${job} has no known result: ${String(result)}`);
    return { job, result: result as JobResult };
  });
  const mac = entries.find(({ job }) => job === macBuild);
  if (!mac)
    throw new Error(
      `gate: the gate does not wait on ${macBuild}, the Mac apps' build`,
    );
  return { jobs: entries.filter((entry) => entry !== mac), macBuild: mac };
}

// [LAW:single-enforcer] Every job must succeed, except the Mac apps' build: a
// saved build of these sources is their one proof. That job skips when an
// earlier build is saved, and one push can see it cancelled after an
// overlapping push saved the build, so its result only explains a missing one.
export function gateFailures(
  { jobs, macBuild }: Needs,
  macAppsSaved: boolean,
): string[] {
  const failed = jobs
    .filter(({ result }) => result !== "success")
    .map(({ job, result }) => `${job}: ${result}`);
  if (macAppsSaved) return failed;
  return [
    ...failed,
    macBuild.result === "success"
      ? `${macBuild.job}: success, but its build of these sources was not saved`
      : `${macBuild.job}: ${macBuild.result}, and no passed build of these sources is saved`,
  ];
}
