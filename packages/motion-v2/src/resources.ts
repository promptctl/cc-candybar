import type { Provider } from "./binding.js";

// [LAW:effects-at-boundaries] Register each acquired use before preparing
// the next. A provider can refuse after acquiring only part of its resources.
export function prepare(
  providers: readonly Provider[],
  releases: Array<() => void>,
) {
  for (const provider of providers) {
    const cause = provider.prepare((release) => releases.push(release));
    if (cause !== undefined) return { requirement: provider.name, cause };
  }
  return undefined;
}

export function release(releases: Array<() => void>) {
  for (const end of releases.reverse()) end();
}
