import type { LoadedChain } from "./dsl-loader.js";

/**
 * Why a write is refused, judged from the chain before it and the chain after
 * it, or null when it may land: a write is blamed for each file it writes
 * that the chain after leaves out, and for each other file the chain after
 * leaves out that the chain before took. A file that was already left out is
 * no write's doing, so a write beside it lands.
 *
 * [LAW:single-enforcer] The one rule and the one wording for a click's write
 * and for the host's landing of it.
 */
export function writeRefusal(
  before: LoadedChain,
  after: LoadedChain,
  written: ReadonlySet<string>,
): string | null {
  const took = new Set(before.layers.map((l) => l.path));
  const blamed = after.broken.filter(
    (b) => written.has(b.path) || took.has(b.path),
  );
  if (blamed.length === 0) return null;
  return `refused: ${blamed
    .map(({ path, error }) =>
      written.has(path)
        ? `${path} would not load after this write — ${error.message}`
        : `this write would leave ${path} out of the bar — ${error.message}`,
    )
    .join("\n")}`;
}
