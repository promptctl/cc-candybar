import type { LoadSource } from "./config-snapshot.js";
import { DEFAULT_DSL_CONFIG } from "./default-dsl-config.js";
import { loadSnapshot, type LoadedChain } from "./dsl-loader.js";

/**
 * A chain loaded to judge a write: the renderer's proof of it and the host's
 * landing of it read the files through this one load, so the two cannot
 * judge one write differently.
 *
 * [LAW:single-enforcer] The judgement only: the advisories of either chain
 * are the bar's own load's to show, which reads the same files.
 */
export const loadForWrite = (source: LoadSource, home: string): LoadedChain =>
  loadSnapshot(source, home, DEFAULT_DSL_CONFIG, { warned: () => {} });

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
    (b) => written.has(b.file) || took.has(b.file),
  );
  if (blamed.length === 0) return null;
  return `refused: ${blamed
    .map(({ file, message }) =>
      written.has(file)
        ? `${file} would not load after this write — ${message}`
        : `this write would leave ${file} out of the bar — ${message}`,
    )
    .join("\n")}`;
}
