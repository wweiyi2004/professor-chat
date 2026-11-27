import { useLayoutEffect, useRef, useState } from 'react'
import { createRoot } from 'react-dom/client'
import { Markdown } from '../../src/components/markdown/Markdown.js'
import '../../src/app/theme.css'
import {
  fixtureId,
  history,
  intervalMs,
  scenarios,
  type Frame,
  type HistoryRow,
  type Scenario,
} from './fixture.js'
import './style.css'

type Bridge = {
  seedAndRead(input: { fixtureId: string; rows: HistoryRow[] }): Promise<HistoryRow[]>
  startReplay(input: { runId: number; intervalMs: number; frames: string[] }): Promise<void>
}

type Run = {
  id: number
  scenario: Scenario
  frames: string[]
  received: number
  renderStart?: number
  firstText?: string
  firstVisibleMs?: number
  previousFrameTime?: number
  frameTimes: number[]
  animation?: number
  timer: number
  sqliteRoundTripMs?: number
  terminal?: Frame & { type: 'completed' | 'failed' | 'interrupted' }
  body: string
  source?: (Frame & { type: 'citation' })['source']
}

const benchmark = {
  attach: (bridge: Bridge) => attachBridge(bridge),
  emit: (runId: number, seq: number, wire: string) => acceptFrame(runId, seq, wire),
  startup: () => ({
    firstContentfulPaintMs:
      performance.getEntriesByName('first-contentful-paint')[0]?.startTime ?? null,
    firstInputMs: firstInputMs ?? null,
  }),
}

let attachBridge: (bridge: Bridge) => void
let acceptFrame: (runId: number, seq: number, wire: string) => void
let firstInputMs: number | undefined

const afterPaint = (callback: () => void) => {
  requestAnimationFrame(() => requestAnimationFrame(callback))
}

function percentile(samples: number[], fraction: number) {
  const sorted = [...samples].sort((a, b) => a - b)
  return sorted[Math.ceil(sorted.length * fraction) - 1] ?? null
}

function Benchmark() {
  const [attached, setAttached] = useState(false)
  const [rows, setRows] = useState<HistoryRow[]>([])
  const [branch, setBranch] = useState(false)
  const [body, setBody] = useState('')
  const [frames, setFrames] = useState<Frame[]>([])
  const [busy, setBusy] = useState(false)
  const [report, setReport] = useState('')
  const bridge = useRef<Bridge>()
  const run = useRef<Run>()
  const nextId = useRef(1)
  const viewport = useRef<HTMLElement>(null)
  const reply = useRef<HTMLElement>(null)
  const [replyKey, setReplyKey] = useState(0)

  const startScroll = (current: Run) => {
    const scroll = (time: number) => {
      const element = viewport.current
      if (!element) {
        return
      }
      if (current.previousFrameTime !== undefined) {
        current.frameTimes.push(time - current.previousFrameTime)
      }
      current.previousFrameTime = time
      const max = element.scrollHeight - element.clientHeight
      element.scrollTop = element.scrollTop + 12 < max ? element.scrollTop + 12 : 0
      current.animation = requestAnimationFrame(scroll)
    }
    current.animation = requestAnimationFrame(scroll)
  }

  const stop = (current: Run) => {
    clearTimeout(current.timer)
    if (current.animation !== undefined) {
      cancelAnimationFrame(current.animation)
    }
    run.current = undefined
    setBusy(false)
  }

  const fail = (current: Run, error: unknown) => {
    if (run.current !== current) {
      return
    }
    stop(current)
    setReport(
      JSON.stringify({ scenario: current.scenario, benchmarkError: String(error) }, null, 2)
    )
  }

  const publish = (current: Run) => {
    if (run.current !== current || !current.terminal || current.firstVisibleMs === undefined) {
      return
    }
    stop(current)
    setReport(
      JSON.stringify(
        {
          fixtureId,
          scenario: current.scenario,
          sqliteRoundTripMs: current.sqliteRoundTripMs,
          firstTextVisibleMs: current.firstVisibleMs,
          scrollFrameCount: current.frameTimes.length,
          scrollFrameMedianMs: percentile(current.frameTimes, 0.5),
          scrollFrameP95Ms: percentile(current.frameTimes, 0.95),
          receivedFrames: current.received,
          bodyChars: current.body.length,
          source: current.source,
          terminal: current.terminal,
        },
        null,
        2
      )
    )
  }

  useLayoutEffect(() => {
    attachBridge = (nativeBridge) => {
      bridge.current = nativeBridge
      setAttached(true)
    }
    acceptFrame = (runId, seq, wire) => {
      const receivedAt = performance.now()
      const current = run.current
      if (!current || current.id !== runId) {
        return
      }
      if (seq !== current.received || wire !== current.frames[seq]) {
        fail(current, new Error(`回放分片不匹配，收到 ${seq}，预期 ${current.received}`))
        return
      }
      current.received++
      const frame = JSON.parse(wire) as Frame
      if (frame.type === 'text') {
        current.renderStart ??= receivedAt
        current.firstText ??= frame.text
        current.body += frame.text
        setBody(current.body)
      } else {
        setFrames((previous) => [...previous, frame])
      }
      if (frame.type === 'citation') {
        current.source = frame.source
      }
      if (frame.type === 'completed' || frame.type === 'failed' || frame.type === 'interrupted') {
        if (current.animation !== undefined) {
          cancelAnimationFrame(current.animation)
        }
        current.terminal = frame
        publish(current)
      }
    }
    Object.assign(window, { professorChatBenchmark: benchmark })
    window.dispatchEvent(new Event('professor-chat-benchmark-ready'))
  }, [])

  useLayoutEffect(() => {
    const current = run.current
    if (!current || current.firstVisibleMs !== undefined || !reply.current) {
      return
    }
    const { renderStart, firstText } = current
    if (renderStart === undefined || firstText === undefined) {
      return
    }
    const element = reply.current
    const check = () => {
      if (!element.textContent?.includes(firstText)) {
        return
      }
      observer.disconnect()
      element.scrollIntoView({ block: 'start' })
      afterPaint(() => {
        if (run.current !== current || current.firstVisibleMs !== undefined) {
          return
        }
        current.firstVisibleMs = performance.now() - renderStart
        if (current.scenario === 'normal' && !current.terminal) {
          startScroll(current)
        }
        publish(current)
      })
    }
    const observer = new MutationObserver(check)
    observer.observe(element, { childList: true, characterData: true, subtree: true })
    check()
    return () => observer.disconnect()
  }, [body])

  const play = async (scenario: Scenario) => {
    const nativeBridge = bridge.current
    if (!nativeBridge || run.current) {
      return
    }
    const current: Run = {
      id: nextId.current++,
      scenario,
      frames: scenarios[scenario].map((frame) => JSON.stringify(frame)),
      received: 0,
      frameTimes: [],
      body: '',
      timer: window.setTimeout(() => fail(current, new Error('回放超时')), 10000),
    }
    run.current = current
    setBusy(true)
    setReplyKey(current.id)
    setBody('')
    setFrames([])
    setReport('')
    setBranch(false)

    try {
      const startedAt = performance.now()
      const savedRows = await nativeBridge.seedAndRead({ fixtureId, rows: history })
      if (run.current !== current) {
        return
      }
      current.sqliteRoundTripMs = performance.now() - startedAt
      if (
        savedRows.length !== history.length ||
        history.some((row, index) => {
          const saved = savedRows[index]
          return (
            saved.id !== row.id ||
            saved.parentId !== row.parentId ||
            saved.role !== row.role ||
            saved.body !== row.body
          )
        })
      ) {
        throw new Error('SQLite 往返数据不一致')
      }
      setRows(savedRows)
      await nativeBridge.startReplay({ runId: current.id, intervalMs, frames: current.frames })
    } catch (error) {
      fail(current, error)
    }
  }

  const alternateIndex = rows.findIndex((row) => row.id === 'a12-alt')
  const visibleRows = rows.filter((row, index) =>
    branch ? index <= alternateIndex && row.id !== 'a12' : row.id !== 'a12-alt'
  )
  const terminal = frames.find(
    (frame) => frame.type === 'completed' || frame.type === 'failed' || frame.type === 'interrupted'
  )

  return (
    <main>
      <header>
        <h1>Professor Chat 宿主对照</h1>
        <label>
          启动输入探针
          <input
            id="input-probe"
            autoComplete="off"
            onInput={(event) => {
              if (firstInputMs === undefined && event.currentTarget.value === 'x') {
                firstInputMs = performance.now()
              }
            }}
          />
        </label>
        <div className="controls">
          <button id="normal" disabled={!attached || busy} onClick={() => void play('normal')}>
            正常回放
          </button>
          <button id="failed" disabled={!attached || busy} onClick={() => void play('failed')}>
            服务错误
          </button>
          <button
            id="interrupted"
            disabled={!attached || busy}
            onClick={() => void play('interrupted')}
          >
            断流回放
          </button>
          <button disabled={!rows.length || busy} onClick={() => setBranch(!branch)}>
            {branch ? '主分支' : '第 12 轮的另一回答'}
          </button>
        </div>
        {!attached && <p>等待原生测量接口</p>}
      </header>
      <section className="viewport" ref={viewport} aria-label="会话">
        {visibleRows.map((row) => (
          <p key={row.id} className={row.role}>
            {row.body}
          </p>
        ))}
        {frames.map((frame, index) => {
          if (frame.type === 'thinking') {
            return (
              <details key={index}>
                <summary>思考</summary>
                {frame.text}
              </details>
            )
          }
          if (frame.type === 'citation') {
            return (
              <p key={index}>
                {frame.source.title} · 第 {frame.source.page} 页
              </p>
            )
          }
          if (frame.type === 'usage') {
            return (
              <p key={index}>
                用量 {frame.inputTokens} / {frame.outputTokens}
              </p>
            )
          }
          return null
        })}
        <article ref={reply} id="reply">
          <Markdown
            key={replyKey}
            content={body}
            loading={busy && !terminal}
            cacheKey="host-benchmark"
            disableLink
          />
        </article>
        {terminal && (
          <p role="status">
            {{ completed: '已完成', failed: '服务错误', interrupted: '连接中断' }[terminal.type]}
          </p>
        )}
      </section>
      <pre id="report" aria-label="测量结果">
        {report}
      </pre>
    </main>
  )
}

const root = document.getElementById('root')
if (!root) {
  throw new Error('缺少宿主对照页面的挂载节点')
}
createRoot(root).render(<Benchmark />)
