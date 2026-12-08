import { createRequire } from "node:module";
import { dirname, join } from "node:path";
import { pathToFileURL } from "node:url";

// [LAW:one-source-of-truth] The one read of `__PARSE_WORKER__`: the code the
// parse worker evaluates. A bundle carries the worker's own code, so its
// worker runs exactly the parse the bundle was built with. A daemon run from
// source runs under tsx, whose loader registers only on a process's main
// thread, so its worker registers tsx itself and then loads the worker's
// module beside the entry. [LAW:no-silent-failure] A source run with no tsx
// to resolve throws here, as the daemon starts.
export function parseWorkerScript(entry: string): string {
  if (typeof __PARSE_WORKER__ !== "undefined") return __PARSE_WORKER__;
  const tsx = pathToFileURL(createRequire(entry).resolve("tsx/esm/api")).href;
  const module = pathToFileURL(
    join(dirname(entry), "transcript-parse-worker.ts"),
  ).href;
  return `import(${JSON.stringify(tsx)}).then(({ register }) => { register(); return import(${JSON.stringify(module)}); });`;
}
