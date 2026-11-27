;(async () => {
  if (!window.HybridWebView) {
    await new Promise((resolve, reject) => {
      const script = document.createElement('script')
      script.src = '/_framework/hybridwebview.js'
      script.onload = resolve
      script.onerror = reject
      document.head.append(script)
    })
  }
  const attach = () => {
    const invoke = (name, input) => {
      const bytes = new TextEncoder().encode(JSON.stringify(input))
      const encoded = btoa(String.fromCharCode(...bytes))
      return window.HybridWebView.InvokeDotNet(name, [encoded])
    }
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
