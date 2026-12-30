import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { realpathSync } from 'node:fs'
import { pathToFileURL, URL } from 'node:url'
import { parse } from 'parse5'
import process from 'node:process'
import console from 'node:console'
import { localAssets } from '../site/asset-version.mjs'

const { fetch, AbortSignal } = globalThis

const root = new URL('https://promptctl.github.io/cc-candybar/')
const catalog = new URL('main/studies.html', root)

function* links(node) {
  const href = node.tagName === 'a' && node.attrs.find(a => a.name === 'href')?.value
  if (href) yield new URL(href, catalog).href
  for (const child of node.childNodes ?? []) yield* links(child)
}

async function read(url) {
  const response = await fetch(url, { redirect: 'error', signal: AbortSignal.timeout(30000) })
  assert.ok(response.ok, response.status + ' at ' + url)
  return response.text()
}

export function destinations(html, routes) {
  const entries = new Set(links(parse(html)))
  const urls = new Set()
  for (const route of routes) {
    const url = new URL(route, new URL('./', catalog))
    assert.ok(url.href.startsWith(new URL('main/', root).href) && entries.has(url.href),
      'Missing production catalogue entry for ' + route)
    urls.add(url.href)
  }
  return urls
}

// A cached page can predate versions.json even at the right production URL.
export function checkRevision(html, url, deployed) {
  const stamp = deployed.slice(0, 12)
  let stamped = false
  for (const asset of localAssets(html)) {
    assert.equal(asset.version, stamp, 'Outdated ' + asset.path + ' at ' + url)
    stamped = true
  }
  if (url === catalog.href) assert.ok(stamped, 'Missing production catalogue revision')
}

// [LAW:verifiable-goals] Production can lag both the reviewed preview and the Pages branch.
async function check() {
  const [merge, ...routes] = process.argv.slice(2)
  assert.ok(merge && /^[a-f0-9]{40}$/.test(merge) && routes.length,
    'Use check-motion-pages.mjs <merged-sha> <public-route>...')
  const { studies } = await import('../site/studies.mjs')
  const { landscapeDir } = await import('../site/landscape-dir.mjs')
  const { versions } = JSON.parse(await read(new URL('versions.json', root)))
  const deployed = versions.find(entry => entry.ref === 'refs/heads/main' && entry.version === 'main')?.sha
  assert.match(deployed, /^[a-f0-9]{40}$/)
  execFileSync('git', ['merge-base', '--is-ancestor', merge, deployed])
  console.log('Deployed', deployed)
  const registered = studies(landscapeDir()).flatMap(section => section.entries.map(entry => entry.href))
  const html = await read(catalog)
  checkRevision(html, catalog.href, deployed)
  for (const url of destinations(html, [...registered, ...routes])) {
    const contents = await read(url)
    assert.ok(contents.trim(), 'Empty study at ' + url)
    if (!url.endsWith('.cast')) checkRevision(contents, url, deployed)
    console.log(url)
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(realpathSync(process.argv[1])).href) check().catch(error => {
  console.error(error.message)
  process.exitCode = 1
})
