// Which workflow jobs hold a credential, and whether any of them restores the
// Actions cache (.github/workflows/, .github/actions/). Any job on a ref can
// write that ref's cache whatever its token, and restoring an entry writes
// wherever its archive says, so a job that holds a credential restores none.
//
// [LAW:no-silent-failure] What this cannot read counts against the job: a
// secret reached by an expression, an input that is still an expression once
// its caller's inputs are bound, an action at a ref it has no rule for, a
// workflow a job calls. Each is reported, never passed as harmless.

type Level = "read" | "write" | "none";

// [LAW:types-are-the-program] What a job's token can do: as the job declares
// it, else as its workflow does, else the repository's default, which is read
// here as able to write.
type Token =
  | { readonly kind: "repository-default" }
  | { readonly kind: "all"; readonly level: "read" | "write" }
  | { readonly kind: "scopes"; readonly scopes: ReadonlyMap<string, Level> };

type Inputs = ReadonlyMap<string, string>;

// [LAW:types-are-the-program] A step as GitHub runs it: a command, an action
// in this repository, or any other action (a docker image included), named as
// the step names it, ref and all.
type Step =
  | { readonly kind: "run" }
  | { readonly kind: "local"; readonly path: string; readonly with: Inputs }
  | { readonly kind: "action"; readonly uses: string; readonly with: Inputs };

export type Job = {
  readonly id: string;
  readonly token: Token;
  /** Each secret it names, the token GitHub issues every job aside. */
  readonly secrets: readonly string[];
} & (
  | { readonly kind: "steps"; readonly steps: readonly Step[] }
  | { readonly kind: "call"; readonly workflow: string }
);

export interface Workflow {
  readonly file: string;
  readonly jobs: readonly Job[];
}

export type LocalAction =
  | {
      readonly kind: "composite";
      /** Each input's default, '' where it declares none, as GitHub reads it. */
      readonly defaults: Inputs;
      readonly steps: readonly Step[];
    }
  | { readonly kind: "other"; readonly using: string };

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === "object" && value !== null && !Array.isArray(value);

function parseToken(where: string, value: unknown, inherited: Token): Token {
  if (value === undefined) return inherited;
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

// An empty input (`cache:`) is null to YAML and '' to GitHub.
const inputsOf = (where: string, value: unknown): Inputs => {
  if (value === undefined) return new Map();
  if (!isRecord(value)) throw new Error(`${where}: its inputs are not a map`);
  return new Map(
    Object.entries(value).map(([name, given]) => [name, given === null ? "" : String(given)]),
  );
};

function parseSteps(where: string, value: unknown): Step[] {
  if (!Array.isArray(value)) throw new Error(`${where}: has no steps`);
  return value.map((step: unknown, index): Step => {
    const at = `${where} step ${index + 1}`;
    if (!isRecord(step)) throw new Error(`${at}: is not a map`);
    if (step.uses === undefined) {
      if (typeof step.run !== "string") throw new Error(`${at}: neither runs a command nor uses an action`);
      return { kind: "run" };
    }
    if (typeof step.uses !== "string") throw new Error(`${at}: its uses is not a string`);
    const inputs = inputsOf(at, step.with);
    return step.uses.startsWith("./")
      ? { kind: "local", path: step.uses.replace(/\/+$/, ""), with: inputs }
      : { kind: "action", uses: step.uses, with: inputs };
  });
}

const strings = (value: unknown): string[] =>
  typeof value === "string"
    ? [value]
    : Array.isArray(value)
      ? value.flatMap(strings)
      : isRecord(value)
        ? Object.values(value).flatMap(strings)
        : [];

const EXPRESSION = /\$\{\{([\s\S]*?)\}\}/g;
// A reference to the secrets context, with its name where the expression
// spells one out.
const SECRET = /(?<![\w.])secrets\b(?:\s*\.\s*([A-Za-z_][\w-]*)|\s*\[\s*'([^']+)'\s*\])?/g;

// The secrets the expressions in these strings reach. GITHUB_TOKEN is the
// job's own token, which its permissions describe.
const secretsNamed = (texts: readonly string[]): string[] => [
  ...new Set(
    texts
      .flatMap((text) => [...text.matchAll(EXPRESSION)].map(([, expression]) => expression!))
      .flatMap((expression) => [...expression.matchAll(SECRET)])
      .map(([, dotted, indexed]) => dotted ?? indexed)
      .filter((name) => name !== "GITHUB_TOKEN")
      .map((name) => (name === undefined ? "secrets reached by an expression" : `secrets.${name}`)),
  ),
];

// [LAW:parse-dont-validate] A workflow file as YAML parsed it.
export function parseWorkflow(file: string, doc: unknown): Workflow {
  if (!isRecord(doc) || !isRecord(doc.jobs)) throw new Error(`${file}: has no jobs`);
  const token = parseToken(file, doc.permissions, { kind: "repository-default" });
  // The workflow's env reaches every job.
  const shared = strings(doc.env);
  return {
    file,
    jobs: Object.entries(doc.jobs).map(([id, job]): Job => {
      const where = `${file} ${id}`;
      if (!isRecord(job)) throw new Error(`${where}: is not a map`);
      const common = {
        id,
        token: parseToken(where, job.permissions, token),
        secrets: [
          ...secretsNamed([...shared, ...strings(job)]),
          // A called workflow given every secret the caller has.
          ...(job.secrets === "inherit" ? ["every secret (inherit)"] : []),
        ],
      };
      if (typeof job.uses === "string") return { ...common, kind: "call", workflow: job.uses };
      return { ...common, kind: "steps", steps: parseSteps(where, job.steps) };
    }),
  };
}

// [LAW:parse-dont-validate] A local action as YAML parsed it. Only a composite
// action's steps can be read, so any other kind is kept as what it runs.
export function parseAction(where: string, doc: unknown): LocalAction {
  if (!isRecord(doc) || !isRecord(doc.runs)) throw new Error(`${where}: is not an action`);
  if (doc.runs.using !== "composite") return { kind: "other", using: String(doc.runs.using) };
  const inputs = doc.inputs ?? {};
  if (!isRecord(inputs)) throw new Error(`${where}: its inputs are not a map`);
  return {
    kind: "composite",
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

const tokenHolds = (token: Token): string[] => {
  switch (token.kind) {
    case "repository-default":
      return ["the repository's default token"];
    case "all":
      return token.level === "write" ? ["write-all"] : [];
    case "scopes":
      return [...token.scopes].filter(([, level]) => level === "write").map(([scope]) => `${scope}: write`);
  }
};

// A job holds a credential if its token can write anything, or it names a
// secret.
export function credentialedJobs(workflows: readonly Workflow[]): Credentialed[] {
  return workflows.flatMap(({ file, jobs }) =>
    jobs.flatMap((job) => {
      const holds = [...tokenHolds(job.token), ...job.secrets];
      return holds.length > 0 ? [{ file, job, holds }] : [];
    }),
  );
}

// The one input that turns a cache-capable action's restore on, the action's
// default for it, and the value that turns it off.
interface Switch {
  readonly input: string;
  readonly byDefault: string;
  readonly off: string;
  readonly restores: string;
}

// [LAW:one-source-of-truth] What each action a job that holds a credential
// uses does to the cache, by the ref it is used at, since another ref is other
// code: a bumped action fails this check until someone reads what it does and
// adds it here. An action named in neither is not known to leave the cache
// alone.
const LEAVES_THE_CACHE_ALONE: ReadonlySet<string> = new Set([
  "actions/checkout@v4",
  "actions/checkout@3d3c42e5aac5ba805825da76410c181273ba90b1",
  "actions/download-artifact@v4",
  "actions/upload-artifact@ea165f8d65b6e75b540449e92b4886f43607fa02",
  "actions/cache/save@v4",
  "actions/attest-build-provenance@v4",
  "brandon-fryslie/gh-pages-multiplexer@v1",
  "promptctl/copirate-code-review-agent@v1",
]);
const SWITCHED: ReadonlyMap<string, Switch> = new Map([
  ["actions/setup-node@v4", { input: "cache", byDefault: "", off: "", restores: "the package manager's store" }],
  ["pnpm/action-setup@v4", { input: "cache", byDefault: "false", off: "false", restores: "the pnpm store" }],
]);

function cacheUse(uses: string, inputs: Inputs): string | undefined {
  if (LEAVES_THE_CACHE_ALONE.has(uses)) return undefined;
  const rule = SWITCHED.get(uses);
  if (!rule) return "is not known to leave the cache alone";
  const value = inputs.get(rule.input) ?? rule.byDefault;
  if (value === rule.off) return undefined;
  return value.includes("${{")
    ? `may restore ${rule.restores}: its ${rule.input} is ${value}, an expression this check does not evaluate`
    : `restores ${rule.restores}`;
}

const INPUT = /\$\{\{\s*inputs\.([\w-]+)\s*\}\}/g;

// A composite action's step, with each `${{ inputs.X }}` its caller decides
// read as the value it was given, or the input's default. Any other
// expression stays, and reads as unknown.
const bind = (step: Step, given: Inputs, defaults: Inputs): Step =>
  step.kind === "run"
    ? step
    : {
        ...step,
        with: new Map(
          [...step.with].map(([name, value]) => [
            name,
            value.replace(INPUT, (_, input: string) => given.get(input) ?? defaults.get(input) ?? ""),
          ]),
        ),
      };

// What a step restores from the cache, or cannot be read for, each named by
// the actions it was reached through.
function restores(
  step: Step,
  actions: ReadonlyMap<string, LocalAction>,
  via: readonly string[],
): string[] {
  switch (step.kind) {
    case "run":
      return [];
    case "local": {
      const at = [...via, step.path];
      if (via.includes(step.path)) throw new Error(`${at.join(" > ")}: uses itself`);
      const action = actions.get(step.path);
      if (!action) throw new Error(`${at.join(" > ")}: no such local action`);
      if (action.kind === "other")
        return [`${at.join(" > ")} runs ${action.using} code this check does not read`];
      return action.steps.flatMap((inner) =>
        restores(bind(inner, step.with, action.defaults), actions, at),
      );
    }
    case "action": {
      const use = cacheUse(step.uses, step.with);
      return use === undefined ? [] : [`${[...via, step.uses].join(" > ")} ${use}`];
    }
  }
}

// [LAW:single-enforcer] The rule, over every job that holds a credential.
export function trustFailures(
  credentialed: readonly Credentialed[],
  actions: ReadonlyMap<string, LocalAction>,
): string[] {
  return credentialed.flatMap(({ file, job, holds }) =>
    (job.kind === "call"
      ? [`calls ${job.workflow}, which this check does not read`]
      : job.steps.flatMap((step) => restores(step, actions, []))
    ).map((found) => `${file} ${job.id}: holds ${holds.join(", ")}, and ${found}`),
  );
}
