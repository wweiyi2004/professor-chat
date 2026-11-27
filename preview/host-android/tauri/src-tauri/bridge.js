;(() => {
  const attach = () => {
    const page = window.professorChatBenchmark
    const { Channel, invoke } = window.__TAURI__.core
    page.attach({
      seedAndRead: (input) => invoke('seed_and_read', { input }),
      startReplay: (input) => {
        const onFrame = new Channel()
        onFrame.onmessage = ({ seq, wire }) => page.emit(input.runId, seq, wire)
        return invoke('start_replay', { input, onFrame })
      },
    })
  }
  if (window.professorChatBenchmark) {
    attach()
  } else {
    window.addEventListener('professor-chat-benchmark-ready', attach, { once: true })
  }
})()
