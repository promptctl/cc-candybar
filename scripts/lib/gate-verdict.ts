// The Test gate's verdict over the jobs it waits on (.github/workflows/release.yml).
import { entries, object, oneOf, read, text } from "../../src/utils/wire-shape";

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

// [LAW:parse-dont-validate] `toJSON(needs)` as the workflow hands it over,
// read as every value another process wrote is: every job with a result
// GitHub reports, the Mac apps' build among them.
const NEEDS = entries<Record<string, { readonly result: JobResult }>>(
  text,
  object({ result: oneOf(RESULTS) }),
);

export function parseNeeds(json: string, macBuild: string): Needs {
  const needs = read(NEEDS, JSON.parse(json));
  if (needs.kind === "missed")
    throw new Error(
      `gate: no result GitHub reports at ${needs.at.map((at) => at || "needs").join(", ")}: ${json}`,
    );
  const jobs = Object.entries(needs.value).map(([job, { result }]): Job => ({ job, result }));
  const mac = jobs.find(({ job }) => job === macBuild);
  if (!mac)
    throw new Error(
      `gate: the gate does not wait on ${macBuild}, the Mac apps' build`,
    );
  return { jobs: jobs.filter((entry) => entry !== mac), macBuild: mac };
}

// [LAW:types-are-the-program] The Mac apps the gate hands on, as the check of
// their attestation found them.
export interface MacApps {
  readonly verified: boolean;
  /** Which run attested them, or why they did not pass. */
  readonly finding: string;
}

// [LAW:parse-dont-validate] The check's outcome and its finding, as the
// workflow hands them over. The check writes a finding on every way out, so
// one with none never ran, and the gate names that rather than a verdict.
export function parseMacApps(
  outcome: string | undefined,
  finding: string | undefined,
): MacApps {
  if (outcome !== "true" && outcome !== "false")
    throw new Error(`gate: the Mac apps' check has no outcome: ${String(outcome)}`);
  if (!finding)
    throw new Error("gate: the Mac apps' check wrote no finding; its step's log says why");
  return { verified: outcome === "true", finding };
}

// [LAW:single-enforcer] Every job must succeed, except the Mac apps' build: it
// skips when an earlier build of these sources passed, and the macOS pool can
// leave it unrun. So the Mac apps pass on files a passed build attested, this
// run's or an earlier one's, and a build that failed here fails the gate
// whatever an earlier one attested.
export function gateFailures(
  { jobs, macBuild }: Needs,
  macApps: MacApps,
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
      return macApps.verified ? failed : [...failed, `Mac apps: ${macApps.finding}`];
  }
}
