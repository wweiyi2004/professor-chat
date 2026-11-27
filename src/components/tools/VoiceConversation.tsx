import { useEffect, useRef, useState } from 'react'
import { Modal } from '../base/Modal.js'
import { startRecording, type Recording } from '../../services/speech/recorder.js'
import { transcribe } from '../../services/api/speech.js'
import { stopReadAloud, toggleReadAloud } from '../../services/speech/readAloud.js'
import { useSettings, resolveModelService } from '../../services/settings.js'
import { useChatStore } from '../../services/chat/store.js'
import { useProjectWorkspace } from '../../services/project/workspace.js'
import {
  instructionFor,
  updateWorkbench,
  useWorkbench,
  type Notebook,
} from '../../services/workbench.js'
import { workbenchText } from '../../services/workbenchModel.js'
import { ensureModelCredential } from '../settings/settingsDialogState.js'
import s from './Workbench.module.css'
export const voiced = (samples: Uint8Array) =>
  Math.sqrt(samples.reduce((total, x) => total + ((x - 128) / 128) ** 2, 0) / samples.length) >
  0.035

export function VoiceConversation({ onClose }: { onClose: () => void }) {
  const zh = useSettings((s) => s.locale === 'zh-CN')
  const [phase, setPhase] = useState(''),
    [error, setError] = useState(''),
    [partial, setPartial] = useState('')
  const [scope] = useState(
    () =>
      'voice/' +
      (useChatStore.getState().activeId ||
        useProjectWorkspace.getState().activeProjectId ||
        'standalone')
  )
  const lines = useWorkbench((s) => s.data.notebooks[scope]?.lines)
  const life = useRef<AbortController | null>(null),
    turn = useRef<AbortController | null>(null),
    mic = useRef<Recording | null>(null)
  const append = (speaker: string, text: string) => {
    const books = useWorkbench.getState().data.notebooks
    const book: Notebook = books[scope] ?? { scene: '', outline: '', cast: [], lines: [] }
    updateWorkbench({
      notebooks: { ...books, [scope]: { ...book, lines: [...book.lines, { speaker, text }] } },
    })
  }
  const stop = () => {
    life.current?.abort()
    life.current = null
    turn.current?.abort()
    mic.current?.cancel()
    mic.current = null
    stopReadAloud()
  }
  useEffect(() => stop, [])
  const start = async () => {
    if (life.current) {
      return
    }
    const host = new AbortController()
    life.current = host
    setError('')
    const service = resolveModelService()
    try {
      if (!(await ensureModelCredential(service.baseUrl, service.id))) {
        setPhase('')
        return
      }
      while (!host.signal.aborted) {
        let limited = false,
          voicing = false,
          above = 0,
          last = 0
        const rec = await startRecording(() => {
          limited = true
        })
        if (host.signal.aborted) {
          rec.cancel()
          break
        }
        mic.current=rec
        setPhase(zh ? '正在聆听' : 'Listening')
        const samples = new Uint8Array(rec.analyser.fftSize)
        while (!host.signal.aborted && !limited) {
          rec.analyser.getByteTimeDomainData(samples)
          if (voiced(samples)) {
            above++
            if (above >= 2) {
              if (!voicing) {
                turn.current?.abort()
                stopReadAloud()
                setPartial('')
                setPhase(zh ? '正在听你说话' : 'Hearing speech')
              }
              voicing = true
              last = performance.now()
            }
          } else {
            above = 0
          }
          if (voicing && performance.now() - last > 800) {
            break
          }
          await new Promise((r) => setTimeout(r, 60))
        }
        const audio = await rec.stop()
        if (mic.current===rec) { mic.current=null }
        if (host.signal.aborted) {
          break
        }
        if (!audio || !voicing) {
          continue
        }
        const current = new AbortController()
        turn.current = current
        void (async () => {
          const text = (
            await transcribe(audio, current.signal, useSettings.getState().apiBaseUrl)
          ).trim()
          if (!text || current.signal.aborted) {
            return
          }
          const history = (useWorkbench.getState().data.notebooks[scope]?.lines ?? []).slice(-16)
          append(zh ? '我' : 'Me', text)
          const answer = await workbenchText(
            service,
            instructionFor(text, 'Answer concisely for spoken conversation.') ?? '',
            [...history.map((l) => l.speaker + ': ' + l.text), text].join('\n'),
            current.signal,
            setPartial
          )
          if (current.signal.aborted) {
            return
          }
          append(service.label, answer)
          setPartial('')
          toggleReadAloud('voice-' + Date.now(), answer, (e) => setError(String(e)))
        })().catch((e) => {
          if (!current.signal.aborted) {
            setError(String(e))
            stop()
            setPhase('')
          }
        })
      }
    } catch (e) {
      if (!host.signal.aborted) {
        setError(String(e))
      }
    } finally {
      if (life.current === host) {
        stop()
        setPhase('')
      }
    }
  }
  return (
    <Modal
      title={zh ? '连续语音对话' : 'Voice conversation'}
      closable
      onClose={onClose}
      className={s.modal}
    >
      <div className={s.body}>
        <p>
          {zh
            ? '停顿后自动送出；朗读时开口可打断。使用设置中的语音服务凭据。'
            : 'Pause to send. Speak to interrupt playback. Speech uses your configured voice service.'}
        </p>
        <button
          onClick={() => {
            if (life.current) {
              stop()
              setPhase('')
            } else {
              void start()
            }
          }}
        >
          {phase ? (zh ? '结束聆听' : 'Stop listening') : zh ? '开始对话' : 'Start conversation'}
        </button>
        <span role="status">{phase}</span>
        {lines?.map((l, i) => (
          <article key={i}>
            <b>{l.speaker}</b>
            <p>{l.text}</p>
          </article>
        ))}
        {partial && <p>{partial}</p>}
        {error && <p role="alert">{error}</p>}
      </div>
    </Modal>
  )
}
