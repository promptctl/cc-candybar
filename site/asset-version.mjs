// [LAW:one-source-of-truth] Pages reuses each version URL between
// deployments. Pin local module and style requests to the same revision.
const revision = process.env.GITHUB_SHA?.slice(0, 12);
export const tag = revision ? "?v=" + revision : "";

export const localAssets = /(?:\b(?:href|src)\s*=\s*|\bfrom\s+|\bimport\s*\(\s*)["']((?:\.\.?\/)?[\w/-]+\.(?:css|js))(\?[^"']*)?(?=["'])/g;

export function versionAssets(html) {
  return html.replaceAll(localAssets, "$&" + tag);
}
