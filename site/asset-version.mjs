// [LAW:one-source-of-truth] Pages reuses each version URL between
// deployments. Pin local module and style requests to the same revision.
export const deployment = process.env.GITHUB_SHA;
export const revision = deployment?.slice(0, 12);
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

// Queries and fragments choose an experience inside one file. A directory
// request, including the guide's ?inspect#demo, serves its own index.
export function studyFile(route) {
  const [name] = route.split(/[?#]/, 1);
  return !name || name.endsWith("/") ? name + "index.html" : name;
}

// Keep a self-contained page identifiable without hashing the injected
// Pages navigation. A different HTML file from the same build must fail too.
const marker = "<!-- cc-candybar:page ";
export function pageStamp(file, sha) {
  return marker + sha + " " + file + " -->\n";
}

export function checkPage(html, file, sha) {
  const stamp = pageStamp(file, sha);
  if (!html.startsWith(stamp) || html.includes(marker, 1) || !html.slice(stamp.length).trim())
    throw new Error(`Missing production page or incorrect revision for ${file} at ${sha}`);
}
