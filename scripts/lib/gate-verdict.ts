// The Test gate's verdict over the jobs it waits on (.github/workflows/release.yml).

// GitHub documents the first four. It reports `abandoned` for a job no runner
// took before it gave up waiting.
const RESULTS = [
  "success",
  "failure",
  "cancelled",
  "skipped",
  "abandoned",
] as const;
export type JobResult = (typeof RESULTS)[number];

const isJobResult = (result: unknown): result is JobResult =>
  (RESULTS as readonly unknown[]).includes(result);

export interface Job {
  readonly job: string;
  readonly result: JobResult;
}

export interface Needs {
  /** The jobs that must each succeed, by name. */
  readonly jobs: ReadonlyArray<Job>;
  /** The job that builds the Mac apps, which need not run to pass. */
  readonly macBuild: Job;
}

// [LAW:parse-dont-validate] `toJSON(needs)` as the workflow hands it over:
// every job with a result GitHub reports, the Mac apps' build among them.
export function parseNeeds(json: string, macBuild: string): Needs {
  const entries = Object.entries(
    JSON.parse(json) as Record<string, { result: unknown }>,
  ).map(([job, { result }]): Job => {
    if (!isJobResult(result))
      throw new Error(`gate: ${job} has no known result: ${String(result)}`);
    return { job, result };
  });
  const mac = entries.find(({ job }) => job === macBuild);
  if (!mac)
    throw new Error(
      `gate: the gate does not wait on ${macBuild}, the Mac apps' build`,
    );
  return { jobs: entries.filter((entry) => entry !== mac), macBuild: mac };
}

// [LAW:single-enforcer] Every job must succeed, except the Mac apps' build: it
// skips when an earlier build of these sources passed, and the macOS pool can
// leave it unrun. So the Mac apps pass on files a passed build vouched for,
// this run's or an earlier one's, and a build that failed here fails the gate
// whatever an earlier one vouched for.
export function gateFailures(
  { jobs, macBuild }: Needs,
  macAppsVouched: boolean,
): string[] {
  const failed = jobs
    .filter(({ result }) => result !== "success")
    .map(({ job, result }) => `${job}: ${result}`);
  const { job, result } = macBuild;
  switch (result) {
    case "failure":
      return [...failed, `${job}: failure`];
    case "success":
    case "skipped":
    case "cancelled":
    case "abandoned":
      return macAppsVouched
        ? failed
        : [
            ...failed,
            `${job}: ${result}, and no passed build vouched for the Mac apps saved under these sources`,
          ];
  }
}
