// [LAW:one-source-of-truth] Pages reuses each version URL between
// deployments. Pin local module and style requests to the same revision.
export const revision = process.env.GITHUB_SHA?.slice(0, 12);
export const tag = revision ? "?v=" + revision : "";

// Match the guide's relative URLs in HTML attributes and inline modules.
// Ignore absolute URLs and strings in the self-contained renderer recordings.
const assets = /((?:\b(?:href|src)\s*=\s*|\bfrom\s*|\bimport\s*(?:\(\s*)?)["'])((?!\/)[\w./-]+\.(?:css|js))(\?[^"'#]*)?(?=["'#])/g;
const params = query => new URLSearchParams(query?.replaceAll("&amp;", "&"));

export function versionAssets(html, version = revision) {
  if (!version) return html;
  return html.replaceAll(assets, (_, prefix, path, query) => {
    const search = params(query);
    search.set("v", version);
    return prefix + path + "?" + search;
  });
}

export function* localAssets(html) {
  for (const [, , path, query] of html.matchAll(assets))
    yield { path, version: params(query).get("v") ?? undefined };
}
