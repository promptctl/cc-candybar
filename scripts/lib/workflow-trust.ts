// Which workflow jobs a credential rests on, and whether any of them restores
// the Actions cache (.github/workflows/, .github/actions/). Any job on a ref
// can write that ref's cache whatever its token, and restoring an entry writes
// wherever its archive says, so a job that holds a credential restores none.
// Nor does a job whose outputs reach one: only that job can write its
// outputs, so the job that reads them acts on whatever it ran.
//
// It reads the actions a job uses, not the commands it runs: what a `run`
// step does is its author's to keep off the cache.
// [LAW:no-silent-failure] Within that, what this cannot read counts against
// the job: a secret reached by an expression, an input that is still an
// expression once its caller's inputs are bound, an action at a ref it has no
// rule for, a workflow a job calls. Each is reported, never passed as
// harmless.

type Level = "read" | "write" | "none";

// [LAW:types-are-the-program] What a job's token can do: as the job declares
// it, else as its workflow does, else the repository's default, which is read
// here as able to write.
type Token =
  | { readonly kind: "repository-default" }
  | { readonly kind: "all"; readonly level: "read" | "write" }
  | { readonly kind: "scopes"; readonly scopes: ReadonlyMap<string, Level> };

// Named in lower case, as GitHub matches an input's name in any case.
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
  /** The jobs it needs whose outputs its expressions read. */
  readonly readsOutputsOf: readonly string[];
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

// [LAW:one-source-of-truth] An input's value as GitHub reads it: an empty
// one (`cache:`, `default:`) is null to YAML and '' to GitHub.
const scalar = (value: unknown): string =>
  value === null || value === undefined ? "" : String(value);

const inputsOf = (where: string, value: unknown): Inputs => {
  if (value === undefined) return new Map();
  if (!isRecord(value)) throw new Error(`${where}: its inputs are not a map`);
  return new Map(
    Object.entries(value).map(([name, given]) => [name.toLowerCase(), scalar(given)]),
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

// [LAW:no-silent-failure] Each `${{ }}` in a string as GitHub's lexer reads
// it: a `}}` inside a single-quoted string ('' is a quote within one) does not
// end the expression, so a secret named after one is still read.
function expressions(where: string, text: string): string[] {
  const found: string[] = [];
  for (let start = text.indexOf("${{"); start !== -1; ) {
    let at = start + 3;
    let quoted = false;
    while (at < text.length && (quoted || !text.startsWith("}}", at))) {
      if (text[at] === "'") quoted = !quoted;
      at += 1;
    }
    if (at >= text.length) throw new Error(`${where}: an expression is never closed: ${text.slice(start)}`);
    found.push(text.slice(start + 3, at));
    start = text.indexOf("${{", at + 2);
  }
  return found;
}

// Every expression GitHub evaluates in this YAML: each `${{ }}`, and each
// `if`, which is an expression whether or not it is wrapped in one.
const expressionsIn = (where: string, value: unknown, key?: string): string[] =>
  typeof value === "string"
    ? key === "if" && !value.includes("${{")
      ? [value]
      : expressions(where, value)
    : Array.isArray(value)
      ? value.flatMap((item) => expressionsIn(where, item))
      : isRecord(value)
        ? Object.entries(value).flatMap(([name, item]) => expressionsIn(where, item, name))
        : [];

// A reference to the secrets context, with its name where the expression
// spells one out. Contexts are matched in any case, as GitHub matches them.
const SECRET = /(?<![\w.])secrets\b(?:\s*\.\s*([A-Za-z_][\w-]*)|\s*\[\s*'([^']+)'\s*\])?/gi;

// The secrets these expressions reach. GITHUB_TOKEN is the job's own token,
// which its permissions describe.
const secretsNamed = (found: readonly string[]): string[] => [
  ...new Set(
    found
      .flatMap((expression) => [...expression.matchAll(SECRET)])
      .map(([, dotted, indexed]) => dotted ?? indexed)
      .filter((name) => name?.toUpperCase() !== "GITHUB_TOKEN")
      .map((name) => (name === undefined ? "secrets reached by an expression" : `secrets.${name}`)),
  ),
];

// A reference to the needs context, with the job it names and what of that
// job it reads, where the expression spells them out.
const NEED = /(?<![\w.])needs\b(?:\s*\.\s*([A-Za-z_][\w-]*)(?:\s*\.\s*([A-Za-z_][\w-]*))?)?/gi;

// The jobs whose outputs these expressions read. A job's result is a verdict,
// not data it made; any other read of a job, or of the whole context, may
// reach its outputs.
const outputsRead = (where: string, found: readonly string[], needs: readonly string[]): string[] => [
  ...new Set(
    found
      .flatMap((expression) => [...expression.matchAll(NEED)])
      .flatMap(([, job, part]) => {
        if (job === undefined) return needs;
        if (part?.toLowerCase() === "result") return [];
        const need = needs.find((id) => id.toLowerCase() === job.toLowerCase());
        if (need === undefined) throw new Error(`${where}: reads needs.${job}, a job it does not need`);
        return [need];
      }),
  ),
];

const needsOf = (where: string, value: unknown): string[] => {
  if (value === undefined) return [];
  if (typeof value === "string") return [value];
  if (Array.isArray(value) && value.every((need) => typeof need === "string")) return value;
  throw new Error(`${where}: its needs are not a job or a list of jobs`);
};

// [LAW:parse-dont-validate] A workflow file as YAML parsed it.
export function parseWorkflow(file: string, doc: unknown): Workflow {
  if (!isRecord(doc) || !isRecord(doc.jobs)) throw new Error(`${file}: has no jobs`);
  const token = parseToken(file, doc.permissions, { kind: "repository-default" });
  // The workflow's env reaches every job.
  const shared = expressionsIn(file, doc.env);
  return {
    file,
    jobs: Object.entries(doc.jobs).map(([id, job]): Job => {
      const where = `${file} ${id}`;
      if (!isRecord(job)) throw new Error(`${where}: is not a map`);
      const own = expressionsIn(where, job);
      const common = {
        id,
        token: parseToken(where, job.permissions, token),
        secrets: [
          ...secretsNamed([...shared, ...own]),
          // A called workflow given every secret the caller has.
          ...(job.secrets === "inherit" ? ["every secret (inherit)"] : []),
        ],
        readsOutputsOf: outputsRead(where, own, needsOf(where, job.needs)),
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
        name.toLowerCase(),
        isRecord(input) ? scalar(input.default) : "",
      ]),
    ),
    steps: parseSteps(where, doc.runs.steps),
  };
}

export interface Trusted {
  readonly file: string;
  readonly job: Job;
  /** Why a credential rests on it: what it holds, and who reads its outputs. */
  readonly why: readonly string[];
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
// secret. A credential rests on every job that holds one, and on every job
// whose outputs reach one, however many jobs they pass through.
export function trustedJobs(workflows: readonly Workflow[]): Trusted[] {
  return workflows.flatMap(({ file, jobs }) => {
    const byId = new Map(jobs.map((job) => [job.id, job]));
    const why = new Map<Job, string[]>(
      jobs.flatMap((job): [Job, string[]][] => {
        const holds = [...tokenHolds(job.token), ...job.secrets];
        return holds.length > 0 ? [[job, [`holds ${holds.join(", ")}`]]] : [];
      }),
    );
    const reach = (reader: Job): void => {
      for (const id of reader.readsOutputsOf) {
        const writer = byId.get(id);
        if (!writer) throw new Error(`${file} ${reader.id}: needs ${id}, which is no job in ${file}`);
        const reason = `${reader.id} reads its outputs`;
        const known = why.get(writer) ?? [];
        if (known.includes(reason)) continue;
        why.set(writer, [...known, reason]);
        reach(writer);
      }
    };
    for (const job of [...why.keys()]) reach(job);
    return jobs.flatMap((job) => {
      const reasons = why.get(job);
      return reasons ? [{ file, job, why: reasons }] : [];
    });
  });
}

// The one input that decides whether a cache-capable action restores, the
// action's default for it, and the value at which it restores nothing.
interface Switch {
  readonly input: string;
  readonly byDefault: string;
  readonly off: string;
  readonly restores: string;
}

// [LAW:one-source-of-truth] What each action a job a credential rests on uses
// does to the cache, by the ref this repository names it at: a step moved to
// another ref fails this check until someone reads what that ref does and
// adds it here. A tag can move upstream without any change here, so what a
// rule says of a tag holds only while the tag's code does what was read. An
// action named in neither is not known to leave the cache alone.
const LEAVES_THE_CACHE_ALONE: ReadonlySet<string> = new Set([
  "actions/checkout@v4",
  "actions/checkout@3d3c42e5aac5ba805825da76410c181273ba90b1",
  "actions/download-artifact@v4",
  "actions/upload-artifact@v4",
  "actions/upload-artifact@ea165f8d65b6e75b540449e92b4886f43607fa02",
  "actions/cache/save@v4",
  "actions/attest-build-provenance@v4",
  "dtolnay/rust-toolchain@stable",
  "brandon-fryslie/gh-pages-multiplexer@v1",
  "promptctl/copirate-code-review-agent@v1",
]);
const SWITCHED: ReadonlyMap<string, Switch> = new Map([
  ["actions/setup-node@v4", { input: "cache", byDefault: "", off: "", restores: "the package manager's store" }],
  ["pnpm/action-setup@v4", { input: "cache", byDefault: "false", off: "false", restores: "the pnpm store" }],
  ["actions/cache/restore@v4", { input: "lookup-only", byDefault: "false", off: "true", restores: "the entry its key names" }],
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

const INPUT = /\$\{\{\s*inputs\.([\w-]+)\s*\}\}/gi;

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
            value.replace(INPUT, (_, input: string) => {
              const name = input.toLowerCase();
              return given.get(name) ?? defaults.get(name) ?? "";
            }),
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

// [LAW:single-enforcer] The rule, over every job a credential rests on.
export function trustFailures(
  trusted: readonly Trusted[],
  actions: ReadonlyMap<string, LocalAction>,
): string[] {
  return trusted.flatMap(({ file, job, why }) =>
    (job.kind === "call"
      ? [`calls ${job.workflow}, which this check does not read`]
      : job.steps.flatMap((step) => restores(step, actions, []))
    ).map((found) => `${file} ${job.id}: ${why.join("; ")}, and ${found}`),
  );
}
