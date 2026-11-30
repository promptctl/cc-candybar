// Which workflow jobs hold a credential, and whether any of them restores the
// Actions cache (.github/workflows/, .github/actions/). Any job on a ref can
// write that ref's cache whatever its token, and restoring an entry writes
// wherever its archive says, so a job that holds a credential restores none.

type Level = "read" | "write" | "none";

// [LAW:types-are-the-program] A token as a workflow or a job declares it.
type Permissions =
  | { readonly kind: "all"; readonly level: "read" | "write" }
  | { readonly kind: "scopes"; readonly scopes: ReadonlyMap<string, Level> };

type Inputs = ReadonlyMap<string, string>;

interface Step {
  /** The action a step runs, or undefined for a `run` step. */
  readonly uses: string | undefined;
  readonly with: Inputs;
}

export interface Job {
  readonly id: string;
  /** Undefined where the job declares none and takes the workflow's. */
  readonly permissions: Permissions | undefined;
  readonly steps: readonly Step[];
  /** The secrets it names, the token GitHub issues every job aside. */
  readonly secrets: readonly string[];
}

export interface Workflow {
  readonly file: string;
  /** Undefined where the workflow declares none: the repository's default. */
  readonly permissions: Permissions | undefined;
  readonly jobs: readonly Job[];
}

export interface CompositeAction {
  /** Each input's default, '' where it declares none, as GitHub reads it. */
  readonly defaults: Inputs;
  readonly steps: readonly Step[];
}

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === "object" && value !== null && !Array.isArray(value);

function parsePermissions(where: string, value: unknown): Permissions | undefined {
  if (value === undefined) return undefined;
  if (value === "read-all") return { kind: "all", level: "read" };
  if (value === "write-all") return { kind: "all", level: "write" };
  if (!isRecord(value))
    throw new Error(`${where}: permissions are not a map, read-all or write-all: ${String(value)}`);
  return {
    kind: "scopes",
    scopes: new Map(
      Object.entries(value).map(([scope, level]): [string, Level] => {
        if (level !== "read" && level !== "write" && level !== "none")
          throw new Error(`${where}: ${scope} is not read, write or none: ${String(level)}`);
        return [scope, level];
      }),
    ),
  };
}

const inputsOf = (where: string, value: unknown): Inputs => {
  if (value === undefined) return new Map();
  if (!isRecord(value)) throw new Error(`${where}: its inputs are not a map`);
  return new Map(Object.entries(value).map(([name, given]) => [name, String(given)]));
};

function parseSteps(where: string, value: unknown): Step[] {
  // [LAW:no-silent-failure] A job with no steps (a reusable workflow's caller)
  // is not modelled, so it is refused rather than passed unread.
  if (!Array.isArray(value)) throw new Error(`${where}: has no steps`);
  return value.map((step: unknown, index) => {
    const at = `${where} step ${index + 1}`;
    if (!isRecord(step)) throw new Error(`${at}: is not a map`);
    if (step.uses !== undefined && typeof step.uses !== "string")
      throw new Error(`${at}: its uses is not a string`);
    return { uses: step.uses, with: inputsOf(at, step.with) };
  });
}

// GITHUB_TOKEN is the job's own token, which its permissions describe.
const SECRET = /\bsecrets(?:\.([A-Za-z_][\w-]*)|\[\s*['"]([^'"]+)['"]\s*\])/g;
const secretsNamed = (text: string): string[] => [
  ...new Set(
    [...text.matchAll(SECRET)]
      .map((match) => (match[1] ?? match[2])!)
      .filter((name) => name !== "GITHUB_TOKEN"),
  ),
];

// [LAW:parse-dont-validate] A workflow file as YAML parsed it.
export function parseWorkflow(file: string, doc: unknown): Workflow {
  if (!isRecord(doc) || !isRecord(doc.jobs)) throw new Error(`${file}: has no jobs`);
  // The workflow's env reaches every job.
  const shared = JSON.stringify(doc.env ?? {});
  return {
    file,
    permissions: parsePermissions(file, doc.permissions),
    jobs: Object.entries(doc.jobs).map(([id, job]) => {
      const where = `${file} ${id}`;
      if (!isRecord(job)) throw new Error(`${where}: is not a map`);
      return {
        id,
        permissions: parsePermissions(where, job.permissions),
        steps: parseSteps(where, job.steps),
        secrets: secretsNamed(shared + JSON.stringify(job)),
      };
    }),
  };
}

// [LAW:parse-dont-validate] A local action as YAML parsed it. Only composite
// actions are modelled, since only their steps can be read.
export function parseAction(where: string, doc: unknown): CompositeAction {
  if (!isRecord(doc) || !isRecord(doc.runs) || doc.runs.using !== "composite")
    throw new Error(`${where}: is not a composite action`);
  const inputs = doc.inputs ?? {};
  if (!isRecord(inputs)) throw new Error(`${where}: its inputs are not a map`);
  return {
    defaults: new Map(
      Object.entries(inputs).map(([name, input]) => [
        name,
        isRecord(input) && input.default !== undefined ? String(input.default) : "",
      ]),
    ),
    steps: parseSteps(where, doc.runs.steps),
  };
}

export interface Credentialed {
  readonly file: string;
  readonly job: Job;
  /** Each credential it holds, as the workflow grants it. */
  readonly holds: readonly string[];
}

// A job holds a credential if its token can write anything, or it names a
// secret. A workflow that declares no permissions takes the repository's
// default, which is read here as able to write.
export function credentialedJobs(workflows: readonly Workflow[]): Credentialed[] {
  return workflows.flatMap(({ file, permissions: shared, jobs }) =>
    jobs.flatMap((job) => {
      const permissions = job.permissions ?? shared;
      const token =
        permissions === undefined
          ? ["the repository's default token"]
          : permissions.kind === "all"
            ? permissions.level === "write" ? ["write-all"] : []
            : [...permissions.scopes]
                .filter(([, level]) => level === "write")
                .map(([scope]) => `${scope}: write`);
      const holds = [...token, ...job.secrets.map((name) => `secrets.${name}`)];
      return holds.length > 0 ? [{ file, job, holds }] : [];
    }),
  );
}

// [LAW:one-source-of-truth] Each action a job that holds a credential may use,
// by what a step of it restores from the cache given its inputs, or undefined
// for nothing. An action not named here is not known to leave the cache alone.
const ACTIONS: Readonly<Record<string, (inputs: Inputs) => string | undefined>> = {
  "actions/cache": () => "restores its entry",
  "actions/cache/restore": (inputs) =>
    inputs.get("lookup-only") === "true" ? undefined : "restores its entry",
  "actions/cache/save": () => undefined,
  "actions/setup-node": (inputs) =>
    inputs.get("cache") ? `restores the ${inputs.get("cache")} store` : undefined,
  "pnpm/action-setup": (inputs) =>
    inputs.get("cache") === "true" ? "restores the pnpm store" : undefined,
  "actions/checkout": () => undefined,
  "actions/upload-artifact": () => undefined,
  "actions/download-artifact": () => undefined,
  "actions/attest-build-provenance": () => undefined,
  "dtolnay/rust-toolchain": () => undefined,
  "brandon-fryslie/gh-pages-multiplexer": () => undefined,
  "promptctl/copirate-code-review-agent": () => undefined,
};

const INPUT = /\$\{\{\s*inputs\.([\w-]+)\s*\}\}/g;

// A composite action's step, with each `${{ inputs.X }}` its caller decides
// read as the value it was given, or the input's default.
const bind = (step: Step, given: Inputs, defaults: Inputs): Step => ({
  uses: step.uses,
  with: new Map(
    [...step.with].map(([name, value]) => [
      name,
      value.replace(INPUT, (_, input: string) => given.get(input) ?? defaults.get(input) ?? ""),
    ]),
  ),
});

// What a step restores from the cache, each named by the actions it was
// reached through.
function restores(
  step: Step,
  actions: ReadonlyMap<string, CompositeAction>,
  via: readonly string[],
): string[] {
  if (step.uses === undefined) return [];
  if (step.uses.startsWith("./")) {
    const path = step.uses.replace(/\/+$/, "");
    const action = actions.get(path);
    if (!action) throw new Error(`${[...via, path].join(" > ")}: no such local action`);
    return action.steps.flatMap((inner) =>
      restores(bind(inner, step.with, action.defaults), actions, [...via, path]),
    );
  }
  const name = step.uses.split("@")[0]!;
  const rule = ACTIONS[name];
  const restored = rule ? rule(step.with) : "is not known to leave the cache alone";
  return restored === undefined ? [] : [`${[...via, name].join(" > ")} ${restored}`];
}

// [LAW:single-enforcer] The rule, over every job that holds a credential.
export function trustFailures(
  credentialed: readonly Credentialed[],
  actions: ReadonlyMap<string, CompositeAction>,
): string[] {
  return credentialed.flatMap(({ file, job, holds }) =>
    job.steps
      .flatMap((step) => restores(step, actions, []))
      .map((restored) => `${file} ${job.id}: holds ${holds.join(", ")}, and ${restored}`),
  );
}
