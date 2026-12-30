// [LAW:one-source-of-truth] Pages reuses each version URL between
// deployments. Pin local module and style requests to the same revision.
export const deployment = process.env.GITHUB_SHA;
const assetRevision = sha => sha?.slice(0, 12);
const revision = assetRevision(deployment);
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

// The assembly also needs each verified path to check the file exists.
function checkedAssets(html, file, sha) {
  const expected = assetRevision(sha);
  return Array.from(html.matchAll(assets), ([, , path, query]) => {
    if ((params(query).get("v") ?? undefined) !== expected)
      throw new Error(`Outdated ${path} in ${file}`);
    return path;
  });
}

// Keep a self-contained page identifiable without hashing the injected
// Pages navigation. A different HTML file from the same build must fail too.
const marker = "<!-- cc-candybar:page ";
export function pageStamp(file, sha) {
  return marker + sha + " " + file + " -->\n";
}

export function checkPage(html, file, sha) {
  if (sha) {
    const stamp = pageStamp(file, sha);
    // The publisher can prepend a head to sketches that omit one.
    const start = html.indexOf(marker);
    if (start < 0 || !html.startsWith(stamp, start) || html.includes(marker, start + 1) ||
        !html.slice(start + stamp.length).trim())
      throw new Error(`Missing production page or incorrect revision for ${file} at ${sha}`);
  }
  return checkedAssets(html, file, sha);
}
