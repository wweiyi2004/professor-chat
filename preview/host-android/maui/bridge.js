;(async () => {
  if (window.__pcMauiBridgeInstalled) {
    return
  }
  window.__pcMauiBridgeInstalled = true
  if (!window.HybridWebView) {
    await new Promise((resolve, reject) => {
      const script = document.createElement('script')
      script.src = '/_framework/hybridwebview.js'
      script.onload = resolve
      script.onerror = reject
      document.head.append(script)
    })
  }
  const toAsciiJson = (value) =>
    JSON.stringify(value).replace(/[\u007f-\uffff]/g, (ch) =>
      `\\u${ch.charCodeAt(0).toString(16).padStart(4, '0')}`
    )
  const attach = () => {
    const invoke = (name, input) => window.HybridWebView.InvokeDotNet(name, [toAsciiJson(input)])
    window.professorChatBenchmark.attach({
      seedAndRead: async (input) => JSON.parse(await invoke('SeedAndRead', input)),
      startReplay: (input) => invoke('StartReplay', input),
    })
  }
  if (window.professorChatBenchmark) {
    attach()
  } else {
    window.addEventListener('professor-chat-benchmark-ready', attach, { once: true })
  }
})()
