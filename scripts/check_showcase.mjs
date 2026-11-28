import assert from 'node:assert/strict'
import { readFile, stat } from 'node:fs/promises'
import vm from 'node:vm'

const site = new URL('../website/', import.meta.url)
const read = (name) => readFile(new URL(name, site), 'utf8')
const repo = 'https://github.com/wweiyi2004/professor-chat/releases'
const code = await read('releases.js')
const resolve = await read('download/resolve.js')
const names = [
  ['windows', '_windows-x64-setup.exe'],
  ['android', '_android-arm64-v8a.apk'],
  ['emulator', '_android-x86_64.apk'],
]
function release(version) {
  const tag = 'v' + version
  return {
    tag_name: tag,
    draft: false,
    prerelease: false,
    html_url: repo + '/tag/' + tag,
    assets: names.map(([, suffix]) => {
      const name = 'Professor-Chat_' + version + suffix
      return {
        name,
        size: 1024,
        state: 'uploaded',
        browser_download_url: repo + '/download/' + tag + '/' + name,
      }
    }),
  }
}
function browser(platform, response) {
  const status = {},
    link = { href: repo + '/latest' },
    navigations = [],
    requests = []
  const ctx = {
    window: {},
    document: {
      documentElement: { dataset: {} },
      querySelector: (s) => (s === '#resolve-status' ? status : link),
    },
    location: {
      search: '?platform=' + platform,
      pathname: '/professor-chat/download/',
      replace: (url) => navigations.push(url),
    },
    localStorage: { getItem: () => null },
    matchMedia: () => ({ matches: false }),
    URLSearchParams,
    setTimeout,
    clearTimeout,
    AbortController,
    fetch: async (url, opts) => {
      requests.push([url, opts])
      return response()
    },
  }
  vm.runInNewContext(code, ctx)
  vm.runInNewContext(resolve, ctx)
  return { status, link, navigations, requests }
}
const ok = (data) => ({ ok: true, json: async () => data })
const settle = () => new Promise((r) => setImmediate(r))
for (const [platform, suffix] of names) {
  let latest = release('1.0.0')
  const sim = browser(platform, () => ok(latest))
  await settle()
  assert.equal(sim.navigations[0], repo + '/download/v1.0.0/Professor-Chat_1.0.0' + suffix)
  assert.equal(sim.link.href, '/professor-chat/download/?platform=' + platform)
  latest = release('1.2.3')
  sim.link.onclick({ preventDefault() {} })
  await settle()
  assert.equal(sim.navigations[1], repo + '/download/v1.2.3/Professor-Chat_1.2.3' + suffix)
  assert(
    sim.requests.every(
      ([u, o]) =>
        u.startsWith('https://api.github.com/repos/wweiyi2004/professor-chat/releases/latest?') &&
        o.cache === 'no-store' &&
        o.credentials === 'omit'
    )
  )
}
for (const response of [
  () => ({ ok: false, status: 403 }),
  () => {
    throw Error('offline')
  },
  () => ok({ ...release('1.2.3'), assets: [] }),
  () => ok({ ...release('1.2.3'), draft: true }),
  () => ok({ ...release('1.2.3'), prerelease: true }),
  () => {
    const data = release('1.2.3')
    data.assets[0].browser_download_url = 'https://unrelated.invalid/program.exe'
    return ok(data)
  },
  () => {
    const data = release('1.2.3')
    data.assets.push(data.assets[0])
    return ok(data)
  },
]) {
  const sim = browser('windows', response)
  await settle()
  assert.equal(sim.navigations.length, 0)
  assert.equal(sim.link.href, repo + '/latest')
}
const unknown = browser('unknown', () => ok(release('1.0.0')))
await settle()
assert.equal(unknown.requests.length, 0)
assert.equal(unknown.link.href, repo + '/latest')
const home = await read('index.html')
for (const [platform] of names) assert(home.includes('./download/?platform=' + platform))
assert(!/releases\/download\/v\d/.test(home))
for (const file of [
  'brand/reading-companion.webp',
  'brand/avatar.webp',
  'brand/icon.png',
  'brand/fonts/display-zh.woff2',
  'brand/fonts/wordmark.woff2',
  'brand/fonts/display-zh-OFL.txt',
  'brand/fonts/wordmark-OFL.txt',
  'media/desktop-chat.webp',
  'media/desktop-home.webp',
  'media/mobile-home.webp',
]) {
  assert((await stat(new URL(file, site))).size > 0, 'Missing ' + file)
}
for (const file of ['app.js', 'releases.js', 'download/resolve.js']) new vm.Script(await read(file))
console.log(
  'Showcase assets, platform routing, release changes, missing assets, rate limits and offline fallback passed.'
)
