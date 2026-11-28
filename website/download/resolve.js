;(() => {
  const status = document.querySelector('#resolve-status')
  const link = document.querySelector('#download-link')
  const { latest, platforms } = window.ProfessorReleases
  const key = new URLSearchParams(location.search).get('platform')
  try {
    const choice = localStorage.getItem('professor-showcase-theme')
    document.documentElement.dataset.theme =
      choice || (matchMedia('(prefers-color-scheme:dark)').matches ? 'dark' : 'light')
  } catch {
    /* The download also works without browser storage. */
  }
  if (!Object.hasOwn(platforms, key)) {
    status.textContent = '请选择下载平台，或在 GitHub 最新发布页查看所有安装包。'
    return
  }
  let resolving = false
  async function resolveDownload() {
    if (resolving) return
    resolving = true
    link.href = window.ProfessorReleases.latestPage
    link.onclick = null
    link.textContent = '前往最新 Release'
    try {
      const release = await latest()
      const asset = release.assets[key]
      if (!asset) {
        status.textContent =
          '最新正式版 ' + release.tag + ' 没有符合此平台的安装包，请查看发布说明。'
        return
      }
      status.textContent =
        '已核对 ' +
        release.tag +
        ' · ' +
        platforms[key].label +
        '。如果下载没有自动开始，请点击下方按钮。'
      link.textContent = '下载安装包'
      // Copying the manual link or opening it in a new tab resolves Latest again.
      link.href = location.pathname + location.search
      link.onclick = (event) => {
        if (event.ctrlKey || event.metaKey || event.shiftKey || event.altKey) return
        event.preventDefault()
        void resolveDownload()
      }
      location.replace(asset.url)
    } catch {
      status.textContent =
        '暂时无法读取 GitHub 的版本信息。请前往最新 Release 选择 ' +
        platforms[key].label +
        ' 安装包。'
    } finally {
      resolving = false
    }
  }
  void resolveDownload()
})()
