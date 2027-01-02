import { readFile } from "node:fs/promises";

// Count the actual installed solver's operations without adding a diagnostic
// surface to the library. Fail if the compiled sites change.
export async function load(url, context, next) {
  if (
    !/\/dist\/(spatial|cohesion|grain-interaction|spring-network|disc-motion|grain-rows)\.js$/.test(
      url,
    )
  )
    return next(url, context);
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
  if (url.endsWith("/disc-motion.js")) {
    instrument(
      /return \{ payments, witnesses: saved, work \};/g,
      (match) =>
        `if (globalThis.__impactDiscWork) globalThis.__impactDiscWork.push({...work}); ${match}`,
      1,
    );
  } else if (url.endsWith("/grain-rows.js")) {
    instrument(
      /const data = block \? block\.data\.slice\(\) : new Float64Array\(2 \* capacity\);/g,
      (match) =>
        `${match} if (block && globalThis.__impactCopyWork) globalThis.__impactCopyWork.bytes += data.byteLength;`,
      1,
    );
  } else if (url.endsWith("/spatial.js")) {
    function count(pattern, name, expected, before = false) {
      const increment = `if (globalThis.__impactWork) globalThis.__impactWork.${name}++;`;
      instrument(
        pattern,
        (match) => (before ? `${increment} ${match}` : `${match} ${increment}`),
        expected,
      );
    }
    count(/for \(let bit = 0; node; bit\+\+\) \{/g, "indexVisits", 1);
    count(/function edit\(node, bit\) \{/g, "indexVisits", 1);
    count(/if \(!root\)\s*return;/g, "indexVisits", 1);
    instrument(
      /while \(node && !node\.entries\)\s*\{\s*node = node\.left \?\? node\.right;\s*\}/g,
      () =>
        `while (node && !node.entries) { if (globalThis.__impactWork) globalThis.__impactWork.indexVisits++; node = node.left ?? node.right; } if (node && globalThis.__impactWork) globalThis.__impactWork.indexVisits++;`,
      1,
    );
    count(
      /for \(const point of lookup\(cells, key\(i \+ dx, j \+ dy\)\) \?\?\s*\[\]\) \{/g,
      "candidates",
      1,
    );
    count(
      /return \{ entries \};|return \{ left, right: next \};/g,
      "writes",
      2,
      true,
    );
  } else if (url.endsWith("/cohesion.js")) {
    instrument(
      /function impulse\(first, second, step\) \{/g,
      (match) =>
        `${match} if (globalThis.__impactWork) globalThis.__impactWork.evaluations++;`,
      1,
    );
  } else if (url.endsWith("/grain-interaction.js")) {
    for (const pattern of [
      /for \(const payment of forces\.values\(\)\) \{/g,
      /for \(const k of keys\)\s*payments\.push\(forces\.get\(k\)\);/g,
    ])
      instrument(
        pattern,
        (match) =>
          match.startsWith("for (const payment")
            ? `${match} if (globalThis.__impactWork) globalThis.__impactWork.cachedPairs++;`
            : `for (const k of keys) { if (globalThis.__impactWork) globalThis.__impactWork.cachedPairs++; payments.push(forces.get(k)); }`,
        1,
      );
  } else {
    instrument(
      /const \{ frame, id \} = queue\[i\];/g,
      (match) =>
        `${match} if (globalThis.__impactWork) globalThis.__impactWork.networkVisits++;`,
      1,
    );
  }
  return { ...result, source };
}
