import { useState } from 'react'
import { invoke } from '@tauri-apps/api/core'
type WindowState = {
  handle: string
  pid: number
  title: string
  minimized: boolean
  maximized: boolean
  foreground: boolean
}
export function WindowTasks({ zh }: { zh: boolean }) {
  const [windows, setWindows] = useState<WindowState[]>([]),
    [selected, select] = useState(''),
    [status, setStatus] = useState(''),
    [busy, setBusy] = useState(false)
  const run = async (action: string) => {
    setBusy(true)
    try {
      if (action === 'list') {
        const list = await invoke<WindowState[]>('windows_task_list')
        setWindows(list)
        select(list[0]?.handle ?? '')
        setStatus('')
      } else {
        const item = windows.find((w) => w.handle === selected)
        if (!item) {
          return
        }
        const state = await invoke<WindowState>('windows_task_apply', {
          handle: item.handle,
          pid: item.pid,
          action,
        })
        setStatus(
          state.title +
            ' · ' +
            (state.minimized
              ? 'minimized'
              : state.maximized
                ? 'maximized'
                : state.foreground
                  ? 'foreground'
                  : 'restored')
        )
      }
    } catch (e) {
      setStatus(String(e))
    } finally {
      setBusy(false)
    }
  }
  return (
    <details>
      <summary>{zh ? 'Windows 窗口任务' : 'Windows window tasks'}</summary>
      <button disabled={busy} onClick={() => void run('list')}>
        {zh ? '读取窗口' : 'List windows'}
      </button>
      {windows.length > 0 && (
        <>
          <select aria-label="Windows" value={selected} onChange={(e) => select(e.target.value)}>
            {windows.map((w) => (
              <option key={w.handle} value={w.handle}>
                {w.title}
              </option>
            ))}
          </select>
          <nav>
            {['focus', 'minimize', 'maximize', 'restore'].map((a, i) => (
              <button key={a} disabled={busy} onClick={() => void run(a)}>
                {zh ? ['切到前台', '最小化', '最大化', '还原'][i] : a}
              </button>
            ))}
          </nav>
        </>
      )}
      <p role="status">{status}</p>
    </details>
  )
}
