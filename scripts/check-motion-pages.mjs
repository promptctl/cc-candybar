import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { realpathSync } from 'node:fs'
import { pathToFileURL, URL } from 'node:url'
import { parse } from 'parse5'
import process from 'node:process'
import console from 'node:console'
import { landscapeDir } from '../site/landscape-dir.mjs'
import { publicGuide, studies, retainedStudies, studyFile } from '../site/studies.mjs'
import { checkPage } from '../site/asset-version.mjs'

const { fetch, AbortSignal } = globalThis

const catalog = new URL('studies.html', publicGuide)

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

export function destinations(html, routes, retained = []) {
  const entries = new Set(links(parse(html)))
  const bookmarks = new Set(retained.map(route => new URL(route, publicGuide).href))
  const urls = new Set()
  for (const route of [...routes, ...retained]) {
    const url = new URL(route, publicGuide)
    assert.ok(url.href.startsWith(publicGuide) && (entries.has(url.href) || bookmarks.has(url.href)),
      'Missing production catalogue entry for ' + route)
    urls.add(url.href)
  }
  return urls
}

// A cached page can predate versions.json even at the right production URL.
export function checkRevision(html, url, deployed) {
  const page = new URL(url, publicGuide)
  assert.ok(page.href.startsWith(publicGuide), 'Not a production URL: ' + url)
  const file = studyFile(page.href.slice(publicGuide.length))
  assert.ok(html.trim(), 'Empty study at ' + url)
  if (file.endsWith('.cast')) return
  checkPage(html, file, deployed)
}

// [LAW:verifiable-goals] Production can lag both the reviewed preview and the Pages branch.
async function check() {
  const [merge, ...routes] = process.argv.slice(2)
  assert.ok(merge && /^[a-f0-9]{40}$/.test(merge) && routes.length,
    'Use check-motion-pages.mjs <merged-sha> <public-route>...')
  const { versions } = JSON.parse(await read(new URL('../versions.json', publicGuide)))
  const deployed = versions.find(entry => entry.ref === 'refs/heads/main' && entry.version === 'main')?.sha
  assert.match(deployed, /^[a-f0-9]{40}$/)
  execFileSync('git', ['merge-base', '--is-ancestor', merge, deployed])
  console.log('Deployed', deployed)
  const groups = studies(landscapeDir())
  const registered = groups.flatMap(section => section.entries.map(entry => entry.href))
  const retained = retainedStudies(groups).map(entry => entry.href)
  const html = await read(catalog)
  checkRevision(html, catalog.href, deployed)
  for (const url of destinations(html, [...registered, ...routes], retained)) {
    checkRevision(await read(url), url, deployed)
    console.log(url)
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(realpathSync(process.argv[1])).href) check().catch(error => {
  console.error(error.message)
  process.exitCode = 1
})
