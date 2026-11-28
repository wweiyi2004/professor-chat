;(() => {
  'use strict'
  const repo = 'wweiyi2004/professor-chat'
  const releases = 'https://github.com/' + repo + '/releases'
  const latestPage = releases + '/latest'
  const api = 'https://api.github.com/repos/' + repo + '/releases/latest'
  const platforms = Object.freeze({
    windows: { label: 'Windows x64', suffix: '_windows-x64-setup.exe' },
    android: { label: 'Android ARM64', suffix: '_android-arm64-v8a.apk' },
    emulator: { label: 'Android x86_64', suffix: '_android-x86_64.apk' },
  })

  async function latest() {
    const controller = new AbortController()
    const timeout = setTimeout(() => controller.abort(), 6500)
    try {
      // Each download resolves GitHub's current stable release, even from an old open tab.
      const response = await fetch(api + '?t=' + Date.now(), {
        cache: 'no-store',
        credentials: 'omit',
        signal: controller.signal,
        headers: { Accept: 'application/vnd.github+json' },
      })
      if (!response.ok) throw Error('release unavailable')
      const release = await response.json()
      if (
        release.draft !== false ||
        release.prerelease !== false ||
        !/^v?\d+\.\d+\.\d+$/.test(release.tag_name) ||
        !Array.isArray(release.assets) ||
        release.html_url !== releases + '/tag/' + release.tag_name
      )
        throw Error('invalid stable release')
      const version = release.tag_name.replace(/^v/, '')
      const assets = {}
      for (const [key, info] of Object.entries(platforms)) {
        const name = 'Professor-Chat_' + version + info.suffix
        const expected = releases + '/download/' + release.tag_name + '/' + name
        const matches = release.assets.filter(
          (a) =>
            a &&
            a.name === name &&
            a.state === 'uploaded' &&
            Number.isSafeInteger(a.size) &&
            a.size > 0 &&
            a.browser_download_url === expected
        )
        if (matches.length === 1) assets[key] = { url: expected, bytes: matches[0].size }
      }
      return { tag: release.tag_name, assets }
    } finally {
      clearTimeout(timeout)
    }
  }
  window.ProfessorReleases = Object.freeze({ latest, latestPage, platforms })
})()
