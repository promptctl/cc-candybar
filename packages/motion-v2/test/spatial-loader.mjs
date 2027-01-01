import { readFile } from "node:fs/promises";

// Count the actual installed solver's operations without adding a diagnostic
// surface to the library. Fail if the compiled sites change.
export async function load(url, context, next) {
  if (!/\/dist\/(spatial|cohesion)\.js$/.test(url)) return next(url, context);
  const result = await next(url, context);
  let source = await readFile(new URL(url), "utf8");
  function instrument(pattern, replacement, expected) {
    let count = 0;
    source = source.replace(pattern, (...args) => {
      count++;
      return replacement(...args);
    });
    if (count !== expected)
      throw Error(`Changed instrumentation site ${pattern}: ${count}`);
  }
  if (url.endsWith("/spatial.js")) {
    for (const [name, count] of [
      ["indexVisits", 3],
      ["candidates", 1],
      ["writes", 2],
    ])
      instrument(
        new RegExp(`if \\(work\\)\\s*work\\.${name}\\+\\+;`, "g"),
        (match) =>
          `if (globalThis.__impactWork) globalThis.__impactWork.${name}++; ${match}`,
        count,
      );
  } else {
    instrument(
      /function impulse\(first, second, step\) \{/g,
      (match) =>
        `${match} if (globalThis.__impactWork) globalThis.__impactWork.evaluations++;`,
      1,
    );
  }
  return { ...result, source };
}
